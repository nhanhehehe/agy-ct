import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type SurfaceSource = "all" | "antigravity" | "antigravity-ide" | "antigravity-cli";

export interface ConversationRecord {
  id: string;
  surface: Exclude<SurfaceSource, "all">;
  surfaceLabel: string;
  transcriptPath: string;
  updatedAt: string;
  mtimeMs: number;
  fileSizeBytes: number;
}

const SURFACE_ROOTS: Array<{
  surface: Exclude<SurfaceSource, "all">;
  label: string;
}> = [
  { surface: "antigravity-ide", label: "IDE" },
  { surface: "antigravity", label: "App" },
  { surface: "antigravity-cli", label: "CLI" },
];

function findTranscriptPath(convDir: string): string | null {
  const candidates = [
    path.join(convDir, ".system_generated", "logs", "transcript.jsonl"),
    path.join(convDir, "transcript.jsonl"),
  ];

  for (const candidate of candidates) {
    try {
      const st = fs.statSync(candidate);
      if (st.isFile()) {
        return candidate;
      }
    } catch {
      // Ignore missing or inaccessible transcript paths.
    }
  }
  return null;
}

export function scanConversations(options?: {
  source?: SurfaceSource;
  limit?: number;
  homeDir?: string;
}): ConversationRecord[] {
  const source = options?.source ?? "all";
  const limit = Math.max(1, Math.min(options?.limit ?? 30, 200));
  const homeDir = options?.homeDir ?? os.homedir();
  const geminiRoot = path.join(homeDir, ".gemini");

  const results: ConversationRecord[] = [];

  for (const entry of SURFACE_ROOTS) {
    if (source !== "all" && source !== entry.surface) {
      continue;
    }

    const brainDir = path.join(geminiRoot, entry.surface, "brain");
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of dirents) {
      if (!dirent.isDirectory()) {
        continue;
      }
      const convId = dirent.name;
      const convDir = path.join(brainDir, convId);
      const transcriptPath = findTranscriptPath(convDir);
      if (!transcriptPath) {
        continue;
      }

      try {
        const st = fs.statSync(transcriptPath);
        results.push({
          id: convId,
          surface: entry.surface,
          surfaceLabel: entry.label,
          transcriptPath,
          updatedAt: new Date(st.mtimeMs).toISOString(),
          mtimeMs: st.mtimeMs,
          fileSizeBytes: st.size,
        });
      } catch {
        // Ignore stat failures.
      }
    }
  }

  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, limit);
}
