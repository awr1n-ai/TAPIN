// These tests exercise the REAL, unmodified TapInAgent class from
// src/agent.ts. Two things are mocked, clearly and only because they
// cannot run in this sandbox / must not consume live quota:
//   - the Workers Durable Object host runtime (ctx.storage etc.) - backed
//     by real node:sqlite, the same engine DO SQLite storage uses, not a
//     hand-rolled reimplementation (test/helpers/fake-workers-runtime.mjs)
//   - @cloudflare/puppeteer / Browser Rendering (test/helpers/fake-puppeteer.mjs)
//   - env.AI.run() / Workers AI (test/helpers/fake-ai.mjs)
// Everything else - the state machine, the HTTP routing inside fetch(),
// the action-selection loop, the checkpoint verification, the audit log -
// is real production code under test.
import { register } from "node:module";
register("./helpers/cf-loader.mjs", import.meta.url);

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unlinkSync, existsSync } from "node:fs";
import { setupAgent, call, assertOrderedSubsequence } from "./helpers/setup.mjs";

const GOAL = "Submit a $99.50 client dinner expense for Acme Corp, categorized as Meals";
const START_URL = "https://tapin.test/portal/expense";
const VERIFY_URL = "https://tapin.test/portal/verify";
const COMPLETE_URL = "https://tapin.test/portal/complete?ref=EXP-TEST01";
const FIELDS = { payee: "Acme Vendor", description: "Client dinner", amount: 99.5, category: "Meals" };
const ACTION_SCRIPT = ["type_payee", "type_description", "type_amount", "select_category", "submit"];

function navigateOnClick(submitTo = VERIFY_URL, continueTo = COMPLETE_URL) {
  return (selector) => {
    if (selector === "#submitBtn") return submitTo;
    if (selector === "#continueBtn") return continueTo;
    return undefined;
  };
}

async function reachNeedsHuman(t, overrides = {}) {
  const { agent, ctx, browser, closeSessionCalls } = await setupAgent(t, {
    puppeteerOpts: {
      sessionId: "sess-abc123",
      liveViewUrl: "https://live.browser.run/ui/view?mock-redacted",
      onClick: navigateOnClick(),
      ...overrides.puppeteerOpts,
    },
    aiOpts: { fields: FIELDS, actionScript: ACTION_SCRIPT, ...overrides.aiOpts },
    dbPath: overrides.dbPath,
    bindingOpts: overrides.bindingOpts,
  });

  await call(agent, "/init", { method: "POST", body: { goal: GOAL, url: START_URL } });
  await call(agent, "/start", { method: "POST" });
  await ctx._flush();

  return { agent, ctx, browser, closeSessionCalls };
}

async function reachHumanActiveVerified(t, overrides = {}) {
  const { agent, ctx, browser, closeSessionCalls } = await reachNeedsHuman(t, overrides);
  await call(agent, "/take-control", { method: "POST" });
  return { agent, ctx, browser, closeSessionCalls };
}

// ---------- 3. Duplicate Hand Back requests ----------

test("3a. hand-back is rejected (409) before the checkpoint is verified, repeatably", async (t) => {
  const { agent, browser } = await reachHumanActiveVerified(t, {
    puppeteerOpts: { tapinStatus: null }, // not yet verified
  });

  const first = await call(agent, "/hand-back", { method: "POST" });
  const second = await call(agent, "/hand-back", { method: "POST" });

  assert.equal(first.status, 409);
  assert.match(first.data.error, /isn't complete yet/);
  assert.equal(second.status, 409);
  assert.match(second.data.error, /isn't complete yet/);

  const status = await call(agent, "/status");
  assert.equal(status.data.task.state, "HUMAN_ACTIVE");
  assert.equal(browser.calls.close, 0, "a rejected hand-back must never close the session");
});

test("3b. hand-back after DONE is rejected and never double-closes the browser", async (t) => {
  const { agent, ctx, browser } = await reachHumanActiveVerified(t, {
    puppeteerOpts: { tapinStatus: "verified", onClick: navigateOnClick(), receiptRef: "EXP-TEST01" },
  });

  const first = await call(agent, "/hand-back", { method: "POST" });
  await ctx._flush();
  assert.equal(first.ok, true);

  const statusAfterFirst = await call(agent, "/status");
  assert.equal(statusAfterFirst.data.task.state, "DONE");
  assert.equal(browser.calls.close, 1);

  const second = await call(agent, "/hand-back", { method: "POST" });
  assert.equal(second.status, 409);
  assert.match(second.data.error, /Cannot hand back while task is DONE/);
  assert.equal(browser.calls.close, 1, "must not close the session a second time");
});

// ---------- 4. Human timeout behavior ----------

test("4. alarm() fails a task stuck in NEEDS_HUMAN and tries to close its session", async (t) => {
  const { agent, browser } = await reachNeedsHuman(t);

  await agent.alarm();

  const status = await call(agent, "/status");
  assert.equal(status.data.task.state, "FAILED");
  assert.match(status.data.task.error, /Human checkpoint timed out/);
  assert.equal(browser.calls.close, 1, "alarm should reconnect and close the abandoned session");
});

test("4b. alarm() is a no-op once the task is already DONE or FAILED", async (t) => {
  const { agent, ctx, browser } = await reachHumanActiveVerified(t, {
    puppeteerOpts: { tapinStatus: "verified", onClick: navigateOnClick(), receiptRef: "EXP-TEST01" },
  });
  await call(agent, "/hand-back", { method: "POST" });
  await ctx._flush();

  await agent.alarm(); // should not disturb a DONE task

  const status = await call(agent, "/status");
  assert.equal(status.data.task.state, "DONE");
  assert.equal(browser.calls.close, 1, "alarm must not try to close an already-closed session");
});

// ---------- 5. Browser session ID persistence and retrieval ----------

test("5. the acquired session id is persisted and retrievable via /status", async (t) => {
  const { agent } = await reachNeedsHuman(t, { puppeteerOpts: { sessionId: "sess-xyz-789" } });
  const status = await call(agent, "/status");
  assert.equal(status.data.task.session_id, "sess-xyz-789");
});

// ---------- 6. Recovery after a simulated Durable Object restart ----------

test("6. a fresh TapInAgent instance over the same storage recovers state, session id, and can finish the task", async (t) => {
  const dbPath = join(tmpdir(), `tapin-restart-${randomUUID()}.sqlite`);
  let firstCtx;
  let secondCtx;
  t.after(() => {
    // node:sqlite holds an OS file handle until closed; Windows refuses to
    // delete a still-open file (EBUSY), so close both connections first.
    firstCtx?._db.close();
    secondCtx?._db.close();
    if (existsSync(dbPath)) unlinkSync(dbPath);
  });

  // "Instance 1": runs up to NEEDS_HUMAN, then is discarded (simulating
  // Durable Object eviction) without ever calling hand-back.
  const first = await reachNeedsHuman(t, { dbPath, puppeteerOpts: { sessionId: "sess-restart-1" } });
  firstCtx = first.ctx;
  const firstStatus = await call(first.agent, "/status");
  assert.equal(firstStatus.data.task.state, "NEEDS_HUMAN");
  assert.equal(firstStatus.data.task.session_id, "sess-restart-1");

  // "Instance 2": brand new TapInAgent + brand new fake ctx, but pointed at
  // the same underlying SQLite file - this is the restart/reconstruction.
  const second = await setupAgent(t, {
    dbPath,
    puppeteerOpts: {
      sessionId: "sess-restart-1", // connect() must be given the SAME persisted id
      tapinStatus: "verified",
      onClick: navigateOnClick(),
      receiptRef: "EXP-RESTART1",
    },
  });
  secondCtx = second.ctx;

  const recoveredStatus = await call(second.agent, "/status");
  assert.equal(recoveredStatus.data.task.state, "NEEDS_HUMAN", "state must survive the simulated restart");
  assert.equal(recoveredStatus.data.task.session_id, "sess-restart-1", "session id must survive the simulated restart");

  await call(second.agent, "/take-control", { method: "POST" });
  const handBack = await call(second.agent, "/hand-back", { method: "POST" });
  await second.ctx._flush();

  assert.equal(handBack.ok, true, "the recovered instance must be able to reconnect and resume");
  const finalStatus = await call(second.agent, "/status");
  assert.equal(finalStatus.data.task.state, "DONE");
});

// ---------- 7. finishAfterResume() with mocked Puppeteer/page responses ----------

test("7. a verified checkpoint resumes, clicks continue, confirms the receipt, and reaches DONE", async (t) => {
  const { agent, ctx, browser } = await reachHumanActiveVerified(t, {
    puppeteerOpts: { tapinStatus: "verified", onClick: navigateOnClick(), receiptRef: "EXP-TEST01" },
  });

  const handBack = await call(agent, "/hand-back", { method: "POST" });
  await ctx._flush();

  assert.equal(handBack.ok, true);
  const status = await call(agent, "/status");
  assert.equal(status.data.task.state, "DONE");
  assert.ok(browser.page.calls.click.includes("#continueBtn"), "finishAfterResume must click continue itself");
  assert.equal(browser.calls.close, 1);
  assert.ok(
    status.data.events.some((e) => e.message.includes("Expense submission completed (reference EXP-TEST01)")),
  );
});

// ---------- 8. An actual receipt must exist before DONE ----------

test("8. missing the completion marker fails the task instead of faking DONE", async (t) => {
  const { agent, ctx, browser } = await reachHumanActiveVerified(t, {
    // tapinStatus verified, but no receiptRef configured - the completion
    // page never actually rendered the marker agent.ts looks for.
    puppeteerOpts: { tapinStatus: "verified", onClick: navigateOnClick() },
  });

  const handBack = await call(agent, "/hand-back", { method: "POST" });
  await ctx._flush();

  assert.equal(handBack.ok, true, "hand-back itself is accepted (checkpoint was verified)");
  const status = await call(agent, "/status");
  assert.equal(status.data.task.state, "FAILED", "must not reach DONE without a real receipt");
  assert.match(status.data.task.error, /Did not land on the completion page/);
  assert.equal(browser.calls.close, 1, "the session must still be cleaned up on this failure path");
});

// ---------- 9. Handling of already-submitted pages ----------

test("9. a human who also clicks continue themselves is recognized, not double-submitted", async (t) => {
  // The initial run must proceed normally and really reach the checkpoint
  // first; only then does the human go further than expected (clicking
  // continue themselves) before hand-back is clicked in the UI.
  const { agent, ctx, browser } = await reachHumanActiveVerified(t, {
    puppeteerOpts: { tapinStatus: "verified", onClick: navigateOnClick(), receiptRef: "EXP-TEST01" },
  });
  browser.page.setUrl(COMPLETE_URL);

  const handBack = await call(agent, "/hand-back", { method: "POST" });
  await ctx._flush();

  assert.equal(handBack.ok, true);
  const status = await call(agent, "/status");
  assert.equal(status.data.task.state, "DONE");
  assert.equal(
    browser.page.calls.click.includes("#continueBtn"),
    false,
    "must not click continue again on an already-submitted page",
  );
  assert.ok(status.data.events.some((e) => e.message.includes("checkpoint was already fully completed")));
});

// ---------- 10. Correct audit timeline ordering ----------

test("10. the audit timeline reflects the real sequence of events, in order", async (t) => {
  const { agent, ctx } = await reachHumanActiveVerified(t, {
    puppeteerOpts: { tapinStatus: "verified", onClick: navigateOnClick(), receiptRef: "EXP-TEST01" },
  });
  await call(agent, "/hand-back", { method: "POST" });
  await ctx._flush();

  const status = await call(agent, "/status");
  const messages = status.data.events.map((e) => e.message);

  assertOrderedSubsequence(assert, messages, [
    'Task created for goal: "' + GOAL + '"',
    "Agent run started",
    "Browser session acquired",
    `Navigated to ${START_URL}`,
    "Interpreted goal ->",
    "Agent observed the page and selected action: type_payee",
    "Agent observed the page and selected action: submit",
    "Reached the verification checkpoint",
    "Verification checkpoint detected - requesting human handoff",
    "Human took control of the live browser session",
    "Resumed the same browser session - checkpoint verified",
    "Expense submission completed (reference EXP-TEST01)",
  ]);
});

// ---------- 11. Browser disconnection / reconnection errors ----------

test("11a. a browser creation failure fails the task with the real error, not a fake success", async (t) => {
  const { agent, ctx } = await setupAgent(t, {
    puppeteerOpts: { launchThrows: "Unable to create new browser: code: 429: message: Rate limit exceeded" },
    aiOpts: { fields: FIELDS, actionScript: ACTION_SCRIPT },
  });

  await call(agent, "/init", { method: "POST", body: { goal: GOAL, url: START_URL } });
  await call(agent, "/start", { method: "POST" });
  await ctx._flush();

  const status = await call(agent, "/status");
  assert.equal(status.data.task.state, "FAILED");
  assert.match(status.data.task.error, /Could not create a browser session/);
  assert.match(status.data.task.error, /429/);
});

test("11c. a mid-run page error closes the session instead of leaving it orphaned", async (t) => {
  const { agent, ctx, browser } = await setupAgent(t, {
    puppeteerOpts: { gotoThrows: "Navigation timed out after 30000ms" },
    aiOpts: { fields: FIELDS, actionScript: ACTION_SCRIPT },
  });

  await call(agent, "/init", { method: "POST", body: { goal: GOAL, url: START_URL } });
  await call(agent, "/start", { method: "POST" });
  await ctx._flush();

  const status = await call(agent, "/status");
  assert.equal(status.data.task.state, "FAILED");
  assert.match(status.data.task.error, /Navigation timed out/);
  assert.equal(browser.calls.close, 1, "a terminally failed task must close its session, not merely disconnect");
  assert.equal(browser.calls.disconnect, 0);
});

test("11d. a Live View request failure closes the session instead of leaving it orphaned", async (t) => {
  const { agent, ctx, browser } = await setupAgent(t, {
    puppeteerOpts: {
      sessionId: "sess-liveview-fail",
      onClick: navigateOnClick(),
      getLiveViewThrows: "Cloudflare.getLiveView failed: 500 internal error",
    },
    aiOpts: { fields: FIELDS, actionScript: ACTION_SCRIPT },
  });

  await call(agent, "/init", { method: "POST", body: { goal: GOAL, url: START_URL } });
  await call(agent, "/start", { method: "POST" });
  await ctx._flush();

  const status = await call(agent, "/status");
  assert.equal(status.data.task.state, "FAILED");
  assert.match(status.data.task.error, /Could not open Live View/);
  assert.equal(browser.calls.close, 1, "a terminally failed task must close its session, not merely disconnect");
  assert.equal(browser.calls.disconnect, 0);
});

test("11b. a reconnect failure during hand-back fails the task as an expired session, not a silent hang, and closes it by ID", async (t) => {
  const { agent, ctx, closeSessionCalls } = await reachHumanActiveVerified(t, {
    puppeteerOpts: {
      sessionId: "sess-handback-reconnect-fail",
      tapinStatus: "verified",
      onClick: navigateOnClick(),
      connectThrows: "Failed to connect: 404 session not found",
    },
  });

  const handBack = await call(agent, "/hand-back", { method: "POST" });
  await ctx._flush();

  assert.equal(handBack.status, 502);
  assert.match(handBack.data.error, /may have expired/);
  const status = await call(agent, "/status");
  assert.equal(status.data.task.state, "FAILED");
  // connect() failing means there was never a live Browser object to
  // close()/disconnect() - the only way to end a possibly-still-alive
  // session is env.BROWSER.closeSession(sessionId) directly.
  assert.deepEqual(closeSessionCalls, ["sess-handback-reconnect-fail"]);
});

test("11e. a reconnect failure during the human-checkpoint timeout also closes the session by ID", async (t) => {
  const { agent, ctx, closeSessionCalls } = await reachNeedsHuman(t, {
    puppeteerOpts: {
      sessionId: "sess-alarm-reconnect-fail",
      connectThrows: "Failed to connect: 404 session not found",
    },
  });

  await agent.alarm();
  await ctx._flush();

  const status = await call(agent, "/status");
  assert.equal(status.data.task.state, "FAILED");
  assert.match(status.data.task.error, /Human checkpoint timed out/);
  assert.deepEqual(closeSessionCalls, ["sess-alarm-reconnect-fail"]);
});

test("11f. closeSessionById never throws even if the binding call itself fails (idempotent cleanup)", async (t) => {
  const { agent, ctx } = await reachHumanActiveVerified(t, {
    puppeteerOpts: {
      sessionId: "sess-double-cleanup",
      tapinStatus: "verified",
      onClick: navigateOnClick(),
      connectThrows: "Failed to connect: 404 session not found",
    },
    bindingOpts: { closeSessionThrows: "already closed" },
  });

  // Must not throw out of the request handler even though the binding's
  // own closeSession() call fails.
  const handBack = await call(agent, "/hand-back", { method: "POST" });
  await ctx._flush();

  assert.equal(handBack.status, 502);
  const status = await call(agent, "/status");
  assert.equal(status.data.task.state, "FAILED");
});

// ---------- 12. Failure state and retry behavior ----------

test("12. a failed task does not prevent a fresh independent task from succeeding", async (t) => {
  const failed = await setupAgent(t, {
    puppeteerOpts: { launchThrows: "Rate limit exceeded" },
    aiOpts: { fields: FIELDS, actionScript: ACTION_SCRIPT },
  });
  await call(failed.agent, "/init", { method: "POST", body: { goal: GOAL, url: START_URL } });
  await call(failed.agent, "/start", { method: "POST" });
  await failed.ctx._flush();
  assert.equal((await call(failed.agent, "/status")).data.task.state, "FAILED");

  // A brand new "Run demo" click creates a brand new, independent task/DO.
  const retry = await reachNeedsHuman(t, { puppeteerOpts: { sessionId: "sess-retry-1" } });
  const retryStatus = await call(retry.agent, "/status");
  assert.equal(retryStatus.data.task.state, "NEEDS_HUMAN", "a prior failure must not affect a new, unrelated task");
});

test("12b. duplicate /start calls on the same task are rejected, not double-run", async (t) => {
  const { agent, ctx } = await reachNeedsHuman(t);
  const secondStart = await call(agent, "/start", { method: "POST" });
  assert.equal(secondStart.status, 409);
  await ctx._flush();
  const status = await call(agent, "/status");
  assert.equal(status.data.task.state, "NEEDS_HUMAN", "a duplicate start must not disturb an in-progress run");
});
