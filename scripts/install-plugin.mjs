import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const targetRoot = path.join(os.homedir(), ".gemini", "config", "plugins", "context-meter");

const requiredFiles = [
  "plugin.json",
  "mcp_config.json",
  "hooks.json",
  "assets/logo.svg",
  "skills/context/SKILL.md",
  "dist/server.mjs",
  "dist/hook-context.mjs",
  "dist/app.html",
];

for (const rel of requiredFiles) {
  const src = path.join(repoRoot, rel);
  if (!fs.existsSync(src)) {
    console.error(`Missing required build artifact: ${src}`);
    console.error("Run `npm run build` before `npm run install:plugin`.");
    process.exit(1);
  }
}

for (const rel of requiredFiles) {
  const src = path.join(repoRoot, rel);
  const dst = path.join(targetRoot, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

console.log(`Installed context-meter plugin to: ${targetRoot}`);
