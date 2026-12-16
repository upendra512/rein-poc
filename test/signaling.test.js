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
  return { body, query, on() {} }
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
