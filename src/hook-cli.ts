import { handleHookEvent } from "./hook-context.ts";

async function readStdinAsync(): Promise<string> {
  process.stdin.setEncoding("utf8");
  let data = "";
  for await (const chunk of process.stdin) {
    data += chunk;
  }
  return data;
}

async function main(): Promise<void> {
  try {
    const raw = await readStdinAsync();
    const out = handleHookEvent(raw);
    process.stdout.write(`${JSON.stringify(out)}\n`);
  } catch (err) {
    console.error("context-meter hook unexpected error:", err);
    process.stdout.write("{}\n");
  }
}

void main();
