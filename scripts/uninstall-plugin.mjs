import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const targetRoot = path.join(os.homedir(), ".gemini", "config", "plugins", "context-meter");

if (!fs.existsSync(targetRoot)) {
  console.log(`Context Meter plugin is not installed at: ${targetRoot}`);
  process.exit(0);
}

fs.rmSync(targetRoot, { recursive: true, force: true });
console.log(`Removed Context Meter plugin from: ${targetRoot}`);
