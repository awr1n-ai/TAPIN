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

      if (url.pathname === "/api/tasks" && request.method === "POST") {
        const id = env.TAPIN_AGENT.newUniqueId();
        const stub = env.TAPIN_AGENT.get(id);
        const initResponse = await stub.fetch("https://tapin-agent/init", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: await request.text(),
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
