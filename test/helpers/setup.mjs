import { createFakeCtx } from "./fake-workers-runtime.mjs";
import { makeFakePuppeteerExports } from "./fake-puppeteer.mjs";
import { makeScriptedAi } from "./fake-ai.mjs";

let counter = 0;
let activeMock = null;

/**
 * Mocks @cloudflare/puppeteer for this test only (auto-restored by
 * node:test when `t` goes out of scope), then dynamically imports the REAL,
 * unmodified src/agent.ts with a cache-busting query string so it picks up
 * this test's mock instead of a previous test's. Returns a real,
 * constructed TapInAgent instance wired to a fake ctx/env.
 *
 * A single test may call this more than once (e.g. to simulate a second,
 * independent task, or a fresh instance over the same storage) - t.mock
 * throws if the same specifier is mocked twice before the first is
 * restored, so restore any prior mock from this helper first.
 */
export async function setupAgent(
  t,
  { puppeteerOpts = {}, aiOpts = {}, dbPath = ":memory:", bindingOpts = {} } = {},
) {
  counter += 1;
  if (activeMock) {
    activeMock.restore();
    activeMock = null;
  }
  const ai = makeScriptedAi(aiOpts);
  const { browser, moduleExports } = makeFakePuppeteerExports(puppeteerOpts);
  activeMock = t.mock.module("@cloudflare/puppeteer", { exports: moduleExports });

  const { TapInAgent } = await import(`../../src/agent.ts?setup=${counter}`);
  const ctx = createFakeCtx(dbPath);
  // env.BROWSER.closeSession(sessionId) - the Browser binding's own
  // id-based cleanup, used when there's no live Browser object to call
  // close()/disconnect() on (e.g. a failed reconnect).
  const closeSessionCalls = [];
  const browserBinding = {
    async closeSession(sessionId) {
      closeSessionCalls.push(sessionId);
      if (bindingOpts.closeSessionThrows) throw new Error(bindingOpts.closeSessionThrows);
      return { status: "closed" };
    },
  };
  const env = { BROWSER: browserBinding, AI: ai };
  const agent = new TapInAgent(ctx, env);

  return { agent, ctx, env, ai, browser, closeSessionCalls };
}

export function makeRequest(path, { method = "GET", body } = {}) {
  const init = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  return new Request(`https://tapin-agent${path}`, init);
}

export async function call(agent, path, opts) {
  const res = await agent.fetch(makeRequest(path, opts));
  const data = await res.json();
  return { status: res.status, ok: res.ok, data };
}

/** Asserts each of `expectedSubstrings` appears, in order, across `messages`. */
export function assertOrderedSubsequence(assert, messages, expectedSubstrings) {
  let cursor = 0;
  for (const expected of expectedSubstrings) {
    const idx = messages.findIndex((m, i) => i >= cursor && m.includes(expected));
    assert.ok(
      idx !== -1,
      `expected to find "${expected}" at or after index ${cursor} in: ${JSON.stringify(messages)}`,
    );
    cursor = idx + 1;
  }
}
