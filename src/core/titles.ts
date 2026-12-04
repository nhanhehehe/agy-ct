import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ALL_SURFACES = ["antigravity", "antigravity-ide", "antigravity-cli"] as const;

function decodePbtxtEscapes(escaped: string): string {
  const bytes: number[] = [];
  let i = 0;

  while (i < escaped.length) {
    const ch = escaped[i];
    if (ch !== "\\") {
      const code = escaped.codePointAt(i) ?? 0;
      const charStr = String.fromCodePoint(code);
      const buf = Buffer.from(charStr, "utf8");
      for (const b of buf) {
        bytes.push(b);
      }
      i += charStr.length;
      continue;
    }

    if (i + 1 >= escaped.length) {
      bytes.push(0x5c);
      break;
    }

    const next = escaped[i + 1];
    if (next >= "0" && next <= "7") {
      let oct = next;
      let j = i + 2;
      while (j < escaped.length && oct.length < 3 && escaped[j] >= "0" && escaped[j] <= "7") {
        oct += escaped[j];
        j += 1;
      }
      bytes.push(parseInt(oct, 8) & 0xff);
      i = j;
      continue;
    }

    if (next === "x" || next === "X") {
      const hex = escaped.slice(i + 2, i + 4);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16) & 0xff);
        i += 4;
        continue;
      }
    }

    let mapped: string;
    switch (next) {
      case "n":
        mapped = "\n";
        break;
      case "r":
        mapped = "\r";
        break;
      case "t":
        mapped = "\t";
        break;
      case '"':
        mapped = '"';
        break;
      case "'":
        mapped = "'";
        break;
      case "\\":
        mapped = "\\";
        break;
      default:
        mapped = next;
        break;
    }
    const buf = Buffer.from(mapped, "utf8");
    for (const b of buf) {
      bytes.push(b);
    }
    i += 2;
  }

  return Buffer.from(bytes).toString("utf8");
}

export function parsePbtxtTitle(raw: string): string | null {
  if (typeof raw !== "string" || !raw.trim()) {
    return null;
  }
  const match = raw.match(/(?:^|\s)title\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (!match) {
    return null;
  }
  const decoded = decodePbtxtEscapes(match[1]).replace(/\s+/g, " ").trim();
  return decoded || null;
}

export function readAnnotationTitle(
  surface: string,
  conversationId: string,
  homeDir?: string
): string | null {
  if (!conversationId.trim()) {
    return null;
  }
  const baseHome = homeDir ?? os.homedir();
  const surfacesToCheck = [
    surface,
    ...ALL_SURFACES.filter((s) => s !== surface),
  ];

  for (const surf of surfacesToCheck) {
    if (!surf) continue;
    const pbtxtPath = path.join(baseHome, ".gemini", surf, "annotations", `${conversationId}.pbtxt`);
    try {
      const raw = fs.readFileSync(pbtxtPath, "utf8");
      const title = parsePbtxtTitle(raw);
      if (title) {
        return title;
      }
    } catch {
      // Ignore missing or unreadable annotation files.
    }
  }

  return null;
}

interface ListConversationsResponse {
  conversations?: Array<{
    id?: string;
    annotations?: {
      title?: string;
    };
  }>;
  nextPageToken?: string;
}

export async function fetchConversationTitlesFromApi(options?: {
  lsAddress?: string;
  csrfToken?: string;
  timeoutMs?: number;
}): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  const lsAddress = (options?.lsAddress ?? process.env.ANTIGRAVITY_LS_ADDRESS ?? "").trim();
  const csrfToken = (options?.csrfToken ?? process.env.ANTIGRAVITY_CSRF_TOKEN ?? "").trim();

  if (!lsAddress || !csrfToken) {
    return titles;
  }

  const timeoutMs = options?.timeoutMs ?? 1500;
  let pageToken: string | undefined;

  for (let page = 0; page < 3; page += 1) {
    try {
      const body: Record<string, unknown> = {
        pageSize: 100,
        includeArchived: true,
      };
      if (pageToken) {
        body.pageToken = pageToken;
      }

      const res = await fetch(
        `http://${lsAddress}/product.v1.ConversationService/ListConversations`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": csrfToken,
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        }
      );

      if (!res.ok) {
        break;
      }

      const data = (await res.json()) as ListConversationsResponse;
      if (Array.isArray(data.conversations)) {
        for (const conv of data.conversations) {
          const id = conv?.id?.trim();
          const title = conv?.annotations?.title?.trim();
          if (id && title) {
            titles.set(id, title);
          }
        }
      }

      const next = data.nextPageToken?.trim();
      if (!next) {
        break;
      }
      pageToken = next;
    } catch {
      break;
    }
  }

  return titles;
}

export function resolveConversationTitle(
  record: { id: string; surface: string },
  apiTitles: Map<string, string>,
  homeDir?: string
): string | undefined {
  const fromApi = apiTitles.get(record.id)?.trim();
  if (fromApi) {
    return fromApi;
  }
  const fromDisk = readAnnotationTitle(record.surface, record.id, homeDir);
  return fromDisk ?? undefined;
}
