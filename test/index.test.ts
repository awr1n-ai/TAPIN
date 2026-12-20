// Tests src/index.ts's own routing: CORS and WebSocket-Origin gating.
// test/agent.test.ts already covers the real TapInAgent class; these
// tests cover the layer in front of it. MOCKED: the Durable Object
// namespace and static-assets binding (test/helpers/fake-worker-env.mjs) -
// no live Cloudflare call, no Browser Rendering session, ever.
import { register } from "node:module";
register("./helpers/cf-loader.mjs", import.meta.url);

import { test } from "node:test";
import assert from "node:assert/strict";
import { makeFakeWorkerEnv } from "./helpers/fake-worker-env.mjs";

// Dynamic import (not static) so the cloudflare:workers redirect from
// register() above is already active before src/index.ts's transitive
// import of src/agent.ts tries to resolve it - a static top-level import
// would be hoisted ahead of that registration.
const handler = (await import("../src/index.ts")).default;

const TASK_ID = "a".repeat(64);
const VERCEL_ORIGIN = "https://tapin.vercel.app";
const UNKNOWN_ORIGIN = "https://evil.example";
const WORKER_ORIGIN = "https://tapin-agent-under-test.example";

function req(path, { method = "GET", origin, headers = {}, body } = {}) {
  const h = new Headers(headers);
  if (origin) h.set("Origin", origin);
  if (body !== undefined) h.set("content-type", "application/json");
  return new Request(`${WORKER_ORIGIN}${path}`, {
    method,
    headers: h,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

// ---------- HTTP CORS ----------

test("1. an allowed Vercel origin gets its exact origin reflected back", async () => {
  const { env } = makeFakeWorkerEnv();
  const res = await handler.fetch(req(`/api/tasks/${TASK_ID}/status`, { origin: VERCEL_ORIGIN }), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), VERCEL_ORIGIN);
});

test("2. an unrecognized origin still gets a normal response, but with no CORS grant", async () => {
  const { env } = makeFakeWorkerEnv();
  const res = await handler.fetch(req(`/api/tasks/${TASK_ID}/status`, { origin: UNKNOWN_ORIGIN }), env);
  assert.equal(res.status, 200, "the server still answers - the browser is what enforces CORS, not a 403 here");
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
});

test("3. OPTIONS preflight from an allowed origin grants the expected headers", async () => {
  const { env } = makeFakeWorkerEnv();
  const res = await handler.fetch(req(`/api/tasks/${TASK_ID}/start`, { method: "OPTIONS", origin: VERCEL_ORIGIN }), env);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), VERCEL_ORIGIN);
  assert.match(res.headers.get("Access-Control-Allow-Methods") ?? "", /POST/);
  assert.match(res.headers.get("Access-Control-Allow-Headers") ?? "", /content-type/i);
  assert.equal(res.headers.get("Vary"), "Origin");
});

test("4. OPTIONS preflight from a rejected origin gets 204 but no CORS grant", async () => {
  const { env } = makeFakeWorkerEnv();
  const res = await handler.fetch(req(`/api/tasks/${TASK_ID}/start`, { method: "OPTIONS", origin: UNKNOWN_ORIGIN }), env);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
});

test("5. a request with no Origin header succeeds with no CORS headers added", async () => {
  const { env } = makeFakeWorkerEnv();
  const res = await handler.fetch(req(`/api/tasks/${TASK_ID}/status`), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
});

test("6. a same-origin request (the existing Cloudflare-hosted frontend) is unaffected", async () => {
  const { env } = makeFakeWorkerEnv();
  const res = await handler.fetch(req(`/api/tasks/${TASK_ID}/status`, { origin: WORKER_ORIGIN }), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), null, "same-origin never needs a CORS grant");
});

test("7. CORS headers are present on a successful API response, with every expected field", async () => {
  const { env } = makeFakeWorkerEnv();
  const res = await handler.fetch(req(`/api/tasks/${TASK_ID}/status`, { origin: VERCEL_ORIGIN }), env);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), VERCEL_ORIGIN);
  assert.notEqual(res.headers.get("Access-Control-Allow-Origin"), "*", "must never be a wildcard");
});

test("8. CORS headers are also present on an API error response", async () => {
  const { env } = makeFakeWorkerEnv();
  const res = await handler.fetch(
    new Request(`${WORKER_ORIGIN}/api/tasks`, {
      method: "POST",
      headers: { Origin: VERCEL_ORIGIN, "content-type": "application/json" },
      body: "not json",
    }),
    env,
  );
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), VERCEL_ORIGIN, "errors must not lose the CORS grant");
});

test("9. /portal/* is completely unaffected by CORS, regardless of Origin", async () => {
  const { env } = makeFakeWorkerEnv();
  const res = await handler.fetch(req("/portal/expense", { origin: UNKNOWN_ORIGIN }), env);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/html/);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), null, "the CORS layer only wraps /api/*");
});

test("10. static asset routing is unaffected and untouched by CORS", async () => {
  const { env, assetsCalls } = makeFakeWorkerEnv();
  const res = await handler.fetch(req("/main.js", { origin: VERCEL_ORIGIN }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(assetsCalls, ["/main.js"]);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
});

test("11. Access-Control-Allow-Origin is never a wildcard across every scenario above", async () => {
  const { env } = makeFakeWorkerEnv();
  for (const origin of [VERCEL_ORIGIN, UNKNOWN_ORIGIN, WORKER_ORIGIN, undefined]) {
    const res = await handler.fetch(req(`/api/tasks/${TASK_ID}/status`, { origin }), env);
    assert.notEqual(res.headers.get("Access-Control-Allow-Origin"), "*");
  }
});

// ---------- WebSocket ----------

test("12. a WebSocket upgrade from an allowed origin reaches the intended Durable Object", async () => {
  const { env, stubCalls, idFromStringCalls } = makeFakeWorkerEnv();
  const res = await handler.fetch(
    req(`/api/tasks/${TASK_ID}/ws`, { origin: VERCEL_ORIGIN, headers: { Upgrade: "websocket" } }),
    env,
  );
  assert.equal(res.status, 200); // fake marker response - see fake-worker-env.mjs
  assert.deepEqual(idFromStringCalls, [TASK_ID], "must look up the exact task id from the URL");
  assert.equal(stubCalls.length, 1);
  assert.equal(stubCalls[0].path, "/ws");
  assert.equal(stubCalls[0].upgradeHeader, "websocket");
});

test("13. a WebSocket upgrade from a rejected origin never reaches the Durable Object", async () => {
  const { env, stubCalls } = makeFakeWorkerEnv();
  const res = await handler.fetch(
    req(`/api/tasks/${TASK_ID}/ws`, { origin: UNKNOWN_ORIGIN, headers: { Upgrade: "websocket" } }),
    env,
  );
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.match(body.error, /Origin not allowed/);
  assert.equal(stubCalls.length, 0, "the DO must never be reached for a rejected origin");
});

test("14. a WebSocket upgrade with no Origin header is allowed through (same-origin/non-browser clients)", async () => {
  const { env, stubCalls } = makeFakeWorkerEnv();
  const res = await handler.fetch(req(`/api/tasks/${TASK_ID}/ws`, { headers: { Upgrade: "websocket" } }), env);
  assert.equal(res.status, 200);
  assert.equal(stubCalls.length, 1, "a missing Origin is treated as allowed, matching existing same-origin behavior");
});

test("15. an invalid upgrade request (missing/wrong Upgrade header) is rejected before reaching the DO", async () => {
  const { env, stubCalls } = makeFakeWorkerEnv();
  const res = await handler.fetch(req(`/api/tasks/${TASK_ID}/ws`, { origin: VERCEL_ORIGIN }), env); // no Upgrade header at all
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /Expected a WebSocket upgrade request/);
  assert.equal(stubCalls.length, 0);
});

test("16. an allowed WebSocket upgrade for a different task id is routed to that exact id", async () => {
  const otherId = "b".repeat(64);
  const { env, idFromStringCalls } = makeFakeWorkerEnv();
  await handler.fetch(req(`/api/tasks/${otherId}/ws`, { origin: VERCEL_ORIGIN, headers: { Upgrade: "websocket" } }), env);
  assert.deepEqual(idFromStringCalls, [otherId]);
});
