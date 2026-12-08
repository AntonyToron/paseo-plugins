import { execCommand } from "@getpaseo/plugin/server";
import { accountEnv, accountKey, type Account, type Family } from "../shared/accounts";
import type { CodexConfiguredServer } from "../shared/codex";
import { parseMcpGet, parseMcpList, type McpServerStatus } from "../shared/mcp";

// `claude mcp list` connects to every server, about 10 seconds with two dozen.
const CLAUDE_TIMEOUT_MS = 90_000;
const BACKGROUND_LIMIT = 2;

export interface LiveResult {
  at: string;
  /** Claude: every server's state. */
  claude: McpServerStatus[] | null;
  /** Codex: its configured servers and their sign-ins; it can't be asked to connect without a thread. */
  codex: CodexConfiguredServer[] | null;
  error: string | null;
}

const results = new Map<string, LiveResult>();
const inFlight = new Map<string, Promise<LiveResult>>();
let backgroundRunning = 0;

export const liveKey = (family: Family, account: Account, cwd: string) =>
  `${accountKey(family, account)}|${cwd}`;
export const liveResult = (key: string) => results.get(key) ?? null;
export const isChecking = (key: string) => inFlight.has(key);

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function runCheck(family: Family, account: Account, cwd: string): Promise<LiveResult> {
  const env = accountEnv(account, family, process.env);
  if (family === "claude") {
    const { stdout } = await execCommand("claude", ["mcp", "list"], {
      cwd,
      env,
      timeout: CLAUDE_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    });
    const servers = parseMcpList(stdout);
    if (!servers.length)
      throw new Error(`\`claude mcp list\` listed no servers: ${stdout.trim().slice(0, 200)}`);
    return { at: new Date().toISOString(), claude: servers, codex: null, error: null };
  }
  const { stdout } = await execCommand("codex", ["mcp", "list", "--json"], {
    cwd,
    env,
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const servers = JSON.parse(stdout) as unknown;
  if (!Array.isArray(servers))
    throw new Error(`\`codex mcp list --json\` didn't list servers: ${stdout.slice(0, 200)}`);
  return {
    at: new Date().toISOString(),
    claude: null,
    codex: servers as CodexConfiguredServer[],
    error: null,
  };
}

/** Checks the account's servers in this folder now, sharing a check already under way. */
export function refreshLive(family: Family, account: Account, cwd: string): Promise<LiveResult> {
  const key = liveKey(family, account, cwd);
  const running = inFlight.get(key);
  if (running) return running;
  const check = runCheck(family, account, cwd)
    .catch((error: unknown): LiveResult => {
      // Keep the last good result, and say the latest check failed.
      const previous = results.get(key);
      return {
        at: previous?.at ?? new Date().toISOString(),
        claude: previous?.claude ?? null,
        codex: previous?.codex ?? null,
        error: errorText(error),
      };
    })
    .then((result) => {
      results.set(key, result);
      return result;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, check);
  return check;
}

/** The latest result if younger than `maxAgeMs` and good, else a new check. */
export async function freshLive(
  family: Family,
  account: Account,
  cwd: string,
  maxAgeMs: number,
): Promise<LiveResult> {
  const current = results.get(liveKey(family, account, cwd));
  if (current && !current.error && Date.now() - Date.parse(current.at) < maxAgeMs) return current;
  return refreshLive(family, account, cwd);
}

/** Starts a check if the last is older than `maxAgeMs`, without waiting, a couple at a time. */
export function refreshInBackground(
  family: Family,
  account: Account,
  cwd: string,
  maxAgeMs: number,
): void {
  const key = liveKey(family, account, cwd);
  const current = results.get(key);
  if (inFlight.has(key) || backgroundRunning >= BACKGROUND_LIMIT) return;
  if (current && Date.now() - Date.parse(current.at) < maxAgeMs) return;
  backgroundRunning += 1;
  void refreshLive(family, account, cwd).finally(() => {
    backgroundRunning -= 1;
  });
}

/** One server's state on the account, checked by itself (a few seconds). */
export async function checkOneServer(
  family: Family,
  account: Account,
  cwd: string,
  server: string,
): Promise<{ ok: boolean; detail: string | null }> {
  const env = accountEnv(account, family, process.env);
  if (family === "claude") {
    const { stdout } = await execCommand("claude", ["mcp", "get", server], {
      cwd,
      env,
      timeout: 60_000,
    });
    const status = parseMcpGet(stdout);
    if (!status) return { ok: false, detail: "Claude didn't say how the server is." };
    if (status.state === "connected") return { ok: true, detail: null };
    return {
      ok: false,
      detail: status.state === "needs-auth" ? "Still needs a sign-in." : status.detail,
    };
  }
  const result = await refreshLive(family, account, cwd);
  if (result.error) return { ok: false, detail: result.error };
  const entry = result.codex?.find((candidate) => candidate.name === server);
  if (!entry) return { ok: false, detail: "Codex doesn't list this server any more." };
  return entry.auth_status === "not_logged_in"
    ? { ok: false, detail: "Still needs a sign-in." }
    : { ok: true, detail: null };
}
