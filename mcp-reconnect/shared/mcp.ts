export type McpState = "connected" | "needs-auth" | "failed" | "pending";

export interface McpServerStatus {
  name: string;
  state: McpState;
  /** Why it failed, when Claude says. */
  detail: string | null;
}

const STATUS_START = / - (?=[✔✘✗!⏸]|Needs|Not checked)/;

/** One status as `claude mcp list` and `claude mcp get` print it, or null for one that says nothing. */
function parseStatus(status: string): Omit<McpServerStatus, "name"> | null {
  if (status.startsWith("✔")) return { state: "connected", detail: null };
  if (/needs authentication/i.test(status)) return { state: "needs-auth", detail: null };
  if (/^[!✗✘]/.test(status)) {
    // "Connected · tools fetch failed — <why>" connects but gives the chat no tools.
    const why =
      status
        .split(/\s+—\s+/)
        .slice(1)
        .join(" — ") || status.replace(/^[!✗✘]\s*/, "");
    return { state: "failed", detail: why.trim() || null };
  }
  return null;
}

/**
 * Reads `claude mcp list`, one server a line:
 *   github: https://api.githubcopilot.com/mcp (HTTP) - ✘ Failed to connect — Server rejected …
 *   notion: https://mcp.notion.com/mcp (HTTP) - ! Needs authentication
 *   aws-mcp: uvx … - ! Connected · tools fetch failed — No AWS credentials available.
 * Names can hold colons (`plugin:slack:slack`) but not ": ", so the name ends at the first one.
 * The status starts at the first " - " before a status mark, since a reason can hold " - " too.
 */
export function parseMcpList(output: string): McpServerStatus[] {
  const servers: McpServerStatus[] = [];
  for (const line of output.split("\n")) {
    const nameEnd = line.indexOf(": ");
    const match = STATUS_START.exec(line);
    if (nameEnd <= 0 || !match || match.index <= nameEnd) continue;
    const status = parseStatus(line.slice(match.index + 3).trim());
    if (status) servers.push({ name: line.slice(0, nameEnd).trim(), ...status });
  }
  return servers;
}

/** Reads the `Status:` line of `claude mcp get <name>`. */
export function parseMcpGet(output: string): Omit<McpServerStatus, "name"> | null {
  const line = output.split("\n").find((candidate) => /^\s*Status:/.test(candidate));
  return line ? parseStatus(line.replace(/^\s*Status:\s*/, "").trim()) : null;
}

// Terminal escape sequences (titles, then cursor moves and colours) are control characters by
// definition, so matching them means matching control characters.
// oxlint-disable-next-line no-control-regex
const TERMINAL_ESCAPES = /\u001b\][^\u0007]*\u0007|\u001b\[[0-9;?]*[A-Za-z]|\r/g;

/** What a pseudo-terminal captured, as text. */
export const stripTerminal = (output: string) => output.replace(TERMINAL_ESCAPES, "");

/**
 * The sign-in URL a CLI's `mcp login --no-browser` prints: the one carrying the OAuth callback.
 */
export function loginUrlFrom(output: string): string | null {
  const urls = stripTerminal(output).match(/https:\/\/[^\s"'<>]+/g) ?? [];
  return urls.find((url) => url.includes("redirect_uri=")) ?? null;
}

interface DeferredToolsDelta {
  type?: string;
  pendingMcpServers?: string[];
  needsAuthMcpServers?: string[];
  failedMcpServers?: { name: string; errorCode?: string; error?: string }[];
}

/**
 * When a chat's tools change, Claude Code records in its transcript every MCP server that is still
 * connecting, needs a sign-in or failed, so the latest such record is the chat's current state.
 * Connected servers aren't listed. Null for any other line.
 */
export function problemsFromTranscriptLine(
  line: string,
): { at: string; servers: McpServerStatus[] } | null {
  if (!line.includes('"deferred_tools_delta"')) return null;
  let record: { timestamp?: string; attachment?: DeferredToolsDelta };
  try {
    record = JSON.parse(line) as typeof record;
  } catch {
    return null;
  }
  const delta = record.attachment;
  if (delta?.type !== "deferred_tools_delta" || !record.timestamp) return null;
  return {
    at: record.timestamp,
    servers: [
      ...(delta.needsAuthMcpServers ?? []).map((name) => ({
        name,
        state: "needs-auth" as const,
        detail: null,
      })),
      ...(delta.failedMcpServers ?? []).map((server) => ({
        name: server.name,
        state: "failed" as const,
        detail: server.error ?? server.errorCode ?? null,
      })),
      ...(delta.pendingMcpServers ?? []).map((name) => ({
        name,
        state: "pending" as const,
        detail: null,
      })),
    ],
  };
}
