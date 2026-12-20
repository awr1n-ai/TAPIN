// MOCKED: stands in for the Durable Object namespace and static-assets
// binding that src/index.ts's fetch() routes to. This never makes a real
// Cloudflare call and never starts a Browser Rendering session - the fake
// stub answers routing requests directly. It exists to test index.ts's
// own routing/CORS/Origin-gating logic in isolation from the real
// TapInAgent class (already covered by test/agent.test.ts).
export function makeFakeWorkerEnv({ allowedOrigins = "https://tapin.vercel.app,http://localhost:3000,http://localhost:5173" } = {}) {
  const stubCalls = [];
  const idFromStringCalls = [];
  const assetsCalls = [];

  const fakeStub = {
    async fetch(url, init) {
      const path = new URL(String(url)).pathname;
      let upgradeHeader = null;
      if (init && typeof init.headers?.get === "function") {
        upgradeHeader = init.headers.get("Upgrade");
      }
      stubCalls.push({ path, upgradeHeader });

      if (path === "/ws") {
        // A real DO returns a 101 Switching Protocols response carrying a
        // webSocket pair here; that mechanic is Workers-runtime-specific
        // and already exercised via live manual testing (Task 2/3). This
        // test only needs to confirm whether the DO was reached at all,
        // so a plain marker response is enough.
        return new Response("fake-websocket-upgrade-reached-do", { status: 200 });
      }
      if (path === "/status") {
        return Response.json({
          ok: true,
          task: {
            id: "task",
            goal: "g",
            url: "https://example.test/portal/expense",
            state: "CREATED",
            session_id: null,
            live_view_url: null,
            error: null,
            created_at: 0,
            updated_at: 0,
          },
          events: [],
        });
      }
      return Response.json({ ok: true });
    },
  };

  const env = {
    TAPIN_AGENT: {
      idFromString(id) {
        idFromStringCalls.push(id);
        return { toString: () => id };
      },
      newUniqueId() {
        return { toString: () => "a".repeat(64) };
      },
      get() {
        return fakeStub;
      },
    },
    BROWSER: {},
    AI: {},
    ASSETS: {
      async fetch(request) {
        assetsCalls.push(new URL(request.url).pathname);
        return new Response("STATIC_ASSET", { status: 200, headers: { "content-type": "text/html" } });
      },
    },
    ALLOWED_ORIGINS: allowedOrigins,
  };

  return { env, stubCalls, idFromStringCalls, assetsCalls };
}
