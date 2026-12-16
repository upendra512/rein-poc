/**
 * WebRTC Signaling Server
 *
 * Bidirectional: phone OR desktop can be the offerer (needed for renegotiation).
 * - POST /api/signal      → Exchange SDP offer/answer (with from: "phone"|"desktop")
 * - GET  /api/signal/ice  → SSE stream for ICE candidates
 */

const MAX_BUFFERED_ICE_CANDIDATES = 256

export function createSignalingServer(app, sseClients) {
  let pendingOffer = null
  let pendingAnswer = null
  const iceCandidates = { desktop: [], phone: [] }

  app.post("/api/signal", (req, res) => {
    const { type, sdp, candidate, from } = req.body
    const sender = from || "phone"
    if (!['phone', 'desktop'].includes(sender)) {
      return res.status(400).json({ error: "Invalid signaling role" })
    }
    if (!['offer', 'answer', 'candidate'].includes(type)) {
      return res.status(400).json({ error: "Unknown signal type" })
    }
    if ((type === 'offer' || type === 'answer') && (typeof sdp !== 'string' || !sdp.trim())) {
      return res.status(400).json({ error: "SDP is required" })
    }
    if (type === 'candidate' && (!candidate || typeof candidate !== 'object')) {
      return res.status(400).json({ error: "ICE candidate is required" })
    }

    // ── OFFER ──────────────────────────────────────────────────
    if (type === "offer") {
      const target = sender === "desktop" ? "phone" : "desktop"
      console.log(`[Signal] SDP offer from ${sender} → forwarding to ${target}`)

      // Forward to the other side via SSE
      const targetClient = sseClients.get(target)
      if (targetClient) {
        targetClient.write(`data: ${JSON.stringify({ type: "offer", sdp, from: sender })}\n\n`)
      }

      if (sender === "desktop") {
        // Desktop sent offer for renegotiation — wait for phone's answer via SSE
        // Desktop will receive the answer through its own SSE stream
        res.json({ ok: true })
        return
      }

      // Phone sent initial offer — wait for desktop answer (polling)
      pendingOffer = { type, sdp }
      const waitForAnswer = () => new Promise((resolve) => {
        let attempts = 0
        const check = setInterval(() => {
          attempts++
          if (pendingAnswer) {
            clearInterval(check)
            const answer = pendingAnswer
            pendingAnswer = null
            resolve(answer)
          } else if (attempts > 100) {
            clearInterval(check)
            resolve(null)
          }
        }, 100)
      })

      waitForAnswer().then((answer) => {
        if (answer) res.json(answer)
        else res.status(408).json({ error: "Timeout waiting for answer" })
      })
      return
    }

    // ── ANSWER ─────────────────────────────────────────────────
    if (type === "answer") {
      if (from === "phone") {
        // Phone is answering a renegotiation offer from desktop → forward to desktop SSE
        console.log("[Signal] SDP answer from phone (renegotiation) → desktop")
        const desktopClient = sseClients.get("desktop")
        if (desktopClient) {
          desktopClient.write(`data: ${JSON.stringify({ type: "answer", sdp, from: "phone" })}\n\n`)
        }
        res.json({ ok: true })
        return
      }

      // Desktop answering initial phone offer
      console.log("[Signal] SDP answer from desktop")
      pendingAnswer = { type, sdp }
      res.json({ ok: true })
      return
    }

    // ── ICE CANDIDATE ──────────────────────────────────────────
    if (type === "candidate") {
      const target = sender === "desktop" ? "phone" : "desktop"
      console.log(`[Signal] ICE from ${sender} → ${target}`)

      const targetClient = sseClients.get(target)
      if (targetClient) {
        targetClient.write(`data: ${JSON.stringify({ type: "candidate", candidate })}\n\n`)
      }

      iceCandidates[sender] = iceCandidates[sender] || []
      iceCandidates[sender].push(candidate)
      if (iceCandidates[sender].length > MAX_BUFFERED_ICE_CANDIDATES) {
        iceCandidates[sender].splice(
          0,
          iceCandidates[sender].length - MAX_BUFFERED_ICE_CANDIDATES,
        )
      }
      res.json({ ok: true })
      return
    }

  })

  // SSE endpoint
  app.get("/api/signal/ice", (req, res) => {
    const role = req.query.role
    if (!['phone', 'desktop'].includes(role)) {
      return res.status(400).json({ error: "Invalid SSE role" })
    }

    res.setHeader("Content-Type", "text/event-stream")
    res.setHeader("Cache-Control", "no-cache")
    res.setHeader("Connection", "keep-alive")
    res.flushHeaders()

    console.log(`[Signal] SSE connected: ${role}`)
    sseClients.set(role, res)

    // Send buffered ICE candidates from the other side
    const other = role === "desktop" ? "phone" : "desktop"
    for (const candidate of (iceCandidates[other] || [])) {
      res.write(`data: ${JSON.stringify({ type: "candidate", candidate })}\n\n`)
    }

    // If desktop connects late and offer is waiting, send it
    if (role === "desktop" && pendingOffer) {
      res.write(`data: ${JSON.stringify(pendingOffer)}\n\n`)
    }

    req.on("close", () => {
      console.log(`[Signal] SSE disconnected: ${role}`)
      if (sseClients.get(role) === res) {
        sseClients.delete(role)
      }
    })
  })
}
