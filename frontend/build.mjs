import { execSync } from "node:child_process";
import { mkdirSync, copyFileSync, rmSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const frontendDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(frontendDir, "..");
const distDir = join(frontendDir, "dist");

if (existsSync(distDir)) rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

execSync("npx tsc -p frontend/tsconfig.json", { stdio: "inherit", cwd: repoRoot });

copyFileSync(join(frontendDir, "index.html"), join(distDir, "index.html"));
copyFileSync(join(frontendDir, "style.css"), join(distDir, "style.css"));

console.log("Frontend build complete ->", distDir);
