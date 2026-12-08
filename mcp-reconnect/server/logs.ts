import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { emptyCodexLog, readCodexLine, type CodexLog } from "../shared/codex";
import { problemsFromTranscriptLine } from "../shared/mcp";
import type { Snapshot } from "../shared/merge";
import { claudeHome } from "./paths";

// Claude writes its MCP record near the end of a turn's start, so a first look at a long transcript
// reads only its tail; after that, only what the chat appends. Codex writes its full list when the
// thread starts, so its logs are read from the beginning once.
const FIRST_LOOK_BYTES = 4 * 1024 * 1024;
const MAX_CATCH_UP_BYTES = 32 * 1024 * 1024;

interface LogCursor {
  path: string;
  offset: number;
  aligned: boolean;
}

const cursors = new Map<string, LogCursor>();
const claudeLatest = new Map<string, Snapshot | null>();
const codexLogs = new Map<string, CodexLog>();
const codexPaths = new Map<string, string>();

export const transcriptPath = (cwd: string, sessionId: string) =>
  join(claudeHome(), "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);

async function readRange(path: string, start: number, end: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(end - start);
    await handle.read(buffer, 0, buffer.length, start);
    return buffer;
  } finally {
    await handle.close();
  }
}

/**
 * Passes each complete line a log gained since the last call to `onLine`, after `onReset` when
 * reading starts over. False when the log doesn't exist.
 */
async function readNewLines(
  key: string,
  path: string,
  from: "tail" | "start",
  onReset: () => void,
  onLine: (line: string) => void,
): Promise<boolean> {
  let size: number;
  try {
    ({ size } = await stat(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  const firstOffset = from === "tail" ? Math.max(0, size - FIRST_LOOK_BYTES) : 0;
  let cursor = cursors.get(key);
  if (!cursor || cursor.path !== path || size < cursor.offset) {
    cursor = { path, offset: firstOffset, aligned: firstOffset === 0 };
    cursors.set(key, cursor);
    onReset();
  } else if (from === "tail" && size - cursor.offset > MAX_CATCH_UP_BYTES) {
    cursor.offset = firstOffset;
    cursor.aligned = false;
  }
  if (size === cursor.offset) return true;
  const buffer = await readRange(path, cursor.offset, size);
  let start = 0;
  if (!cursor.aligned) {
    const newline = buffer.indexOf(0x0a);
    if (newline < 0) return true;
    start = newline + 1;
    cursor.aligned = true;
  }
  const end = buffer.lastIndexOf(0x0a);
  if (end >= start) {
    for (const line of buffer.subarray(start, end).toString("utf8").split("\n")) onLine(line);
    cursor.offset += end + 1;
  } else cursor.offset += start;
  return true;
}

/** What the chat's Claude process last recorded about its servers: the ones with problems. */
export async function claudeRecorded(agentId: string, path: string): Promise<Snapshot | null> {
  const exists = await readNewLines(
    agentId,
    path,
    "tail",
    () => claudeLatest.set(agentId, null),
    (line) => {
      const found = problemsFromTranscriptLine(line);
      if (found) claudeLatest.set(agentId, found);
    },
  );
  return exists ? (claudeLatest.get(agentId) ?? null) : null;
}

/**
 * Codex keeps a thread's log under sessions/<year>/<month>/<day>/, by the local date it started,
 * and its ids are UUIDv7, which begin with that start time in milliseconds.
 */
async function codexLogPath(home: string, sessionId: string): Promise<string | null> {
  const cached = codexPaths.get(sessionId);
  if (cached) return cached;
  const startedMs = Number.parseInt(sessionId.replace(/-/g, "").slice(0, 12), 16);
  if (!Number.isFinite(startedMs)) return null;
  const pad = (value: number) => String(value).padStart(2, "0");
  // A day either side, in case the clock's zone changed since.
  for (const shift of [0, -1, 1]) {
    const day = new Date(startedMs + shift * 86_400_000);
    const dir = join(
      home,
      "sessions",
      String(day.getFullYear()),
      pad(day.getMonth() + 1),
      pad(day.getDate()),
    );
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const name = names.find((candidate) => candidate.endsWith(`-${sessionId}.jsonl`));
    if (name) {
      codexPaths.set(sessionId, join(dir, name));
      return join(dir, name);
    }
  }
  return null;
}

export async function readCodexLog(
  agentId: string,
  home: string,
  sessionId: string,
): Promise<CodexLog | null> {
  const path = await codexLogPath(home, sessionId);
  if (!path) return null;
  const exists = await readNewLines(
    agentId,
    path,
    "start",
    () => codexLogs.set(agentId, emptyCodexLog()),
    (line) => {
      const log = codexLogs.get(agentId);
      if (log) readCodexLine(log, line);
    },
  );
  return exists ? (codexLogs.get(agentId) ?? null) : null;
}
