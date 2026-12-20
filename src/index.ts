import puppeteer from "@cloudflare/puppeteer";
import type { Env } from "./types";
import { describeError } from "./types";
import { handlePortalRequest } from "./portal";

export { TapInAgent } from "./agent";

function jsonError(message: string, status = 400): Response {
  return Response.json({ ok: false, error: message }, { status });
}

function getStub(env: Env, taskId: string) {
  const id = env.TAPIN_AGENT.idFromString(taskId);
  return env.TAPIN_AGENT.get(id);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    try {
      if (url.pathname.startsWith("/portal/")) {
        return await handlePortalRequest(request);
      }

      // Read-only quota diagnostic: never launches or acquires a browser.
      // Session IDs are deliberately omitted from the response (only a
      // count is returned) so this is safe to expose without leaking
      // account/session details.
      if (url.pathname === "/api/diagnostics/limits" && request.method === "GET") {
        try {
          const limits = await puppeteer.limits(env.BROWSER);
          return Response.json({
            ok: true,
            activeSessionCount: limits.activeSessions.length,
            maxConcurrentSessions: limits.maxConcurrentSessions,
            allowedBrowserAcquisitions: limits.allowedBrowserAcquisitions,
            timeUntilNextAllowedBrowserAcquisitionMs: limits.timeUntilNextAllowedBrowserAcquisition,
            usedBrowserTimeSeconds: limits.usedBrowserTimeSeconds ?? null,
          });
        } catch (err) {
          return jsonError(`Could not fetch Browser Rendering limits: ${describeError(err)}`, 502);
        }
      }

      if (url.pathname === "/api/tasks" && request.method === "POST") {
        let payload: { goal?: unknown; url?: unknown };
        try {
          payload = await request.json();
        } catch {
          return jsonError("Request body must be JSON", 400);
        }

        // MVP scope guard: the agent may only ever drive this deployment's
        // own mock portal, never an arbitrary attacker- or user-supplied
        // destination. This is enforced here (the only public entry point
        // that creates a task) before a Durable Object or browser session
        // is ever created.
        if (typeof payload.url === "string" && payload.url.trim()) {
          let target: URL;
          try {
            target = new URL(payload.url.trim());
          } catch {
            return jsonError("That is not a valid URL", 400);
          }
          if (target.origin !== url.origin || !target.pathname.startsWith("/portal/")) {
            return jsonError(
              `This deployment only automates its own mock portal. Use a URL under ${url.origin}/portal/`,
              400,
            );
          }
        }

        const id = env.TAPIN_AGENT.newUniqueId();
        const stub = env.TAPIN_AGENT.get(id);
        const initResponse = await stub.fetch("https://tapin-agent/init", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!initResponse.ok) return initResponse;
        const body = (await initResponse.json()) as { ok: boolean; task: unknown };
        return Response.json({ ok: true, taskId: id.toString(), task: body.task });
      }

      const taskMatch = url.pathname.match(
        /^\/api\/tasks\/([0-9a-f]+)\/(ws|start|take-control|hand-back|status)$/,
      );
      if (taskMatch) {
        const [, taskId, action] = taskMatch;
        let stub;
        try {
          stub = getStub(env, taskId);
        } catch {
          return jsonError("Invalid task id", 400);
        }

        if (action === "ws") {
          if (request.headers.get("Upgrade") !== "websocket") {
            return jsonError("Expected a WebSocket upgrade request", 400);
          }
          return stub.fetch(`https://tapin-agent/${action}`, request);
        }

        const method = action === "status" ? "GET" : "POST";
        return stub.fetch(`https://tapin-agent/${action}`, { method });
      }

      return env.ASSETS.fetch(request);
    } catch (err) {
      return jsonError(`Unexpected server error: ${describeError(err)}`, 500);
    }
  },
} satisfies ExportedHandler<Env>;
