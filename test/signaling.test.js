import assert from "node:assert/strict"
import test from "node:test"

import { createSignalingServer } from "../src/server/signaling.js"

function createApp() {
  const routes = new Map()
  return {
    post(path, handler) { routes.set(`POST ${path}`, handler) },
    get(path, handler) { routes.set(`GET ${path}`, handler) },
    handler(method, path) { return routes.get(`${method} ${path}`) },
  }
}

function createResponse() {
  const writes = []
  return {
    writes,
    setHeader() {},
    flushHeaders() {},
    write(value) { writes.push(value) },
    json(value) { this.body = value; return this },
    status(code) { this.statusCode = code; return this },
  }
}

function createRequest(body = {}, query = {}) {
  const events = new Map()
  return {
    body,
    query,
    on(event, handler) { events.set(event, handler) },
    emit(event) { events.get(event)?.() },
  }
}

test("signaling servers keep candidate buffers isolated", () => {
  const first = createApp()
  const second = createApp()
  createSignalingServer(first, new Map())
  createSignalingServer(second, new Map())

  first.handler("POST", "/api/signal")(
    createRequest({ type: "candidate", from: "phone", candidate: { candidate: "one" } }),
    createResponse(),
  )

  const response = createResponse()
  second.handler("GET", "/api/signal/ice")(
    createRequest({}, { role: "desktop" }),
    response,
  )
  assert.equal(response.writes.length, 0)
})

test("invalid signaling payloads are rejected", () => {
  const app = createApp()
  createSignalingServer(app, new Map())
  const signal = app.handler("POST", "/api/signal")

  for (const body of [
    { type: "bogus", from: "phone" },
    { type: "offer", from: "attacker", sdp: "v=0" },
    { type: "offer", from: "phone", sdp: "" },
    { type: "candidate", from: "phone", candidate: null },
  ]) {
    const response = createResponse()
    signal(createRequest(body), response)
    assert.equal(response.statusCode, 400)
  }
})

test("candidate buffering is capped", () => {
  const app = createApp()
  createSignalingServer(app, new Map())
  const signal = app.handler("POST", "/api/signal")
  const originalLog = console.log
  console.log = () => {}
  try {
    for (let index = 0; index < 300; index += 1) {
      signal(
        createRequest({ type: "candidate", from: "phone", candidate: { candidate: String(index) } }),
        createResponse(),
      )
    }
  } finally {
    console.log = originalLog
  }

  const response = createResponse()
  app.handler("GET", "/api/signal/ice")(createRequest({}, { role: "desktop" }), response)
  assert.equal(response.writes.length, 256)
  assert.match(response.writes[0], /"44"/)
})

test("an older SSE disconnect cannot remove a replacement client", () => {
  const app = createApp()
  const clients = new Map()
  createSignalingServer(app, clients)
  const connect = app.handler("GET", "/api/signal/ice")
  const firstRequest = createRequest({}, { role: "phone" })
  const firstResponse = createResponse()
  const secondResponse = createResponse()

  connect(firstRequest, firstResponse)
  connect(createRequest({}, { role: "phone" }), secondResponse)
  firstRequest.emit("close")

  assert.equal(clients.get("phone"), secondResponse)
})

test("SSE rejects unknown roles", () => {
  const app = createApp()
  createSignalingServer(app, new Map())
  const response = createResponse()
  app.handler("GET", "/api/signal/ice")(createRequest({}, { role: "unknown" }), response)
  assert.equal(response.statusCode, 400)
})
