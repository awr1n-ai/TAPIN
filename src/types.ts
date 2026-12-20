import type { TapInAgent } from "./agent";

// BrowserRun is declared globally by @cloudflare/workers-types.
export interface Env {
  TAPIN_AGENT: DurableObjectNamespace<TapInAgent>;
  BROWSER: BrowserRun;
  AI: Ai;
  ASSETS: Fetcher;
}

export function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
