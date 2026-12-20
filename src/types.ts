import type { TapInAgent } from "./agent";

// BrowserRun is declared globally by @cloudflare/workers-types.
export interface Env {
  TAPIN_AGENT: DurableObjectNamespace<TapInAgent>;
  BROWSER: BrowserRun;
  AI: Ai;
  ASSETS: Fetcher;
  // Comma-separated allowlist of origins permitted to call /api/* from a
  // different origin (e.g. a frontend hosted on Vercel). Not a secret -
  // just CORS configuration - set via wrangler.jsonc "vars".
  ALLOWED_ORIGINS: string;
}

export function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
