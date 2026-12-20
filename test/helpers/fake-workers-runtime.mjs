// MOCKED: stands in for the real Cloudflare Workers / Durable Object host
// runtime (workerd), which cannot run in this sandbox (native binary spawn
// is blocked - see Task 2/3 reports). Persistence is backed by node:sqlite,
// the same underlying engine Durable Object SQLite storage uses, so query
// behavior is real SQLite, not a hand-rolled reimplementation. Everything
// else here (alarms, waitUntil, WebSocket accept/broadcast) is a minimal,
// clearly-fake shim over the small surface agent.ts actually calls.
import { DatabaseSync } from "node:sqlite";

export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}

function makeSqlApi(db) {
  return {
    exec(query, ...bindings) {
      const stmt = db.prepare(query);
      if (query.trim().toUpperCase().startsWith("SELECT")) {
        return stmt.all(...bindings);
      }
      stmt.run(...bindings);
      return [];
    },
  };
}

/**
 * Creates a fake DurableObjectState. Pass the same `dbPath` to a second call
 * to simulate "the same underlying storage, a fresh DO instance" - i.e. a
 * restart/eviction-and-reconstruction, per Durable Objects' real guarantee
 * that SQLite storage (unlike in-memory fields) survives that.
 */
export function createFakeCtx(dbPath = ":memory:") {
  const db = new DatabaseSync(dbPath);
  const sockets = [];
  const pending = [];
  let alarmAt = null;

  return {
    storage: {
      sql: makeSqlApi(db),
      async setAlarm(ts) {
        alarmAt = ts;
      },
      async deleteAlarm() {
        alarmAt = null;
      },
      getAlarm() {
        return alarmAt;
      },
    },
    waitUntil(promise) {
      pending.push(promise);
    },
    acceptWebSocket(ws) {
      sockets.push(ws);
    },
    getWebSockets() {
      return sockets;
    },
    // Test-only: drain every queued waitUntil (and anything it queues while
    // running) so assertions can run after background work settles.
    async _flush() {
      for (let i = 0; i < 20 && pending.length > 0; i++) {
        const batch = pending.splice(0);
        await Promise.allSettled(batch);
      }
    },
    _db: db,
  };
}

export function createFakeSocket() {
  const sent = [];
  return {
    sent,
    send(data) {
      sent.push(JSON.parse(data));
    },
    close() {},
  };
}
