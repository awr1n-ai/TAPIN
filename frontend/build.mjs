import { execSync } from "node:child_process";
import { mkdirSync, copyFileSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const frontendDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(frontendDir, "..");
const distDir = join(frontendDir, "dist");

if (existsSync(distDir)) rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

execSync("npx tsc -p frontend/tsconfig.json", { stdio: "inherit", cwd: repoRoot });

// TAPIN_BACKEND_ORIGIN: unset/empty (the default) builds the same-origin
// copy used by the existing Cloudflare deployment - unchanged behavior.
// Set it (e.g. in Vercel's project Environment Variables) to the
// Cloudflare Worker's absolute origin to build a copy that talks to that
// backend cross-origin instead. This is the only place this value is read.
const backendOrigin = (process.env.TAPIN_BACKEND_ORIGIN ?? "").trim();
const html = readFileSync(join(frontendDir, "index.html"), "utf8").replace(
  "%TAPIN_BACKEND_ORIGIN%",
  backendOrigin,
);
writeFileSync(join(distDir, "index.html"), html);
copyFileSync(join(frontendDir, "style.css"), join(distDir, "style.css"));

console.log("Frontend build complete ->", distDir, backendOrigin ? `(backend: ${backendOrigin})` : "(same-origin)");
