// Custom ESM resolution hook. Node's default loader rejects the
// "cloudflare:" URL scheme outright, so mock.module() can't intercept it
// directly. This redirects that one specifier to our local fake runtime
// before the default resolver ever sees it - everything else (including
// @cloudflare/puppeteer, a normal npm package) is untouched here and can be
// mocked per-test with node:test's mock.module() instead.
const FAKE_WORKERS_RUNTIME_URL = new URL("./fake-workers-runtime.mjs", import.meta.url).href;

// src/*.ts uses extensionless relative imports (./types, ./state), which is
// correct for the project's real build (tsconfig "moduleResolution":
// "Bundler", resolved by wrangler's esbuild-based bundler at deploy time -
// confirmed working across every deploy in Task 2/3). Plain Node's
// resolver requires an explicit extension, so when a relative import
// fails to resolve as-is, retry it with each of these before giving up.
// This is test-infrastructure-only; production source is untouched.
const EXTENSIONS_TO_TRY = [".ts", ".mts", ".js", ".mjs"];

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "cloudflare:workers") {
    return { url: FAKE_WORKERS_RUNTIME_URL, shortCircuit: true };
  }

  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    if (err?.code !== "ERR_MODULE_NOT_FOUND" || !specifier.startsWith(".")) {
      throw err;
    }
    for (const ext of EXTENSIONS_TO_TRY) {
      try {
        return await nextResolve(specifier + ext, context);
      } catch {
        // try the next extension
      }
    }
    throw err;
  }
}
