import { spawnProcess } from "@getpaseo/plugin/server";
import type { ChildProcess } from "node:child_process";
import { accountEnv, accountKey, type Account, type Family } from "../shared/accounts";
import type { SignIn } from "../shared/contracts";
import { loginUrlFrom, stripTerminal } from "../shared/mcp";
import { checkOneServer } from "./live";

const URL_WAIT_MS = 30_000;
const BROWSER_WAIT_MS = 10 * 60_000;
/** How long a finished sign-in keeps showing its result. */
const RESULT_SHOWN_MS = 2 * 60_000;

interface Session {
  child: ChildProcess | null;
  state: SignIn;
  endedAt: number | null;
}

const sessions = new Map<string, Session>();

const sessionKey = (family: Family, account: Account, server: string) =>
  `${accountKey(family, account)}|${server}`;

export function signInState(family: Family, account: Account, server: string): SignIn | null {
  const session = sessions.get(sessionKey(family, account, server));
  if (!session) return null;
  if (session.endedAt && Date.now() - session.endedAt > RESULT_SHOWN_MS) return null;
  return session.state;
}

const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * Each CLI takes the browser's callback only while it could also read a pasted URL. Claude also
 * insists on a terminal, so it runs under `script`'s pseudo-terminal (which on macOS refuses a pipe
 * as input, hence /dev/null). Codex quits once its input closes, so its pipe stays open.
 */
function spawnLogin(family: Family, account: Account, cwd: string, server: string) {
  const command = [family, "mcp", "login", server, "--no-browser"];
  const env = { ...accountEnv(account, family, process.env), COLUMNS: "4000" };
  if (family === "codex")
    return spawnProcess(command[0] ?? family, command.slice(1), {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
  const args =
    process.platform === "darwin"
      ? ["-q", "/dev/null", ...command]
      : ["-q", "-c", command.map(shellQuote).join(" "), "/dev/null"];
  return spawnProcess("script", args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
}

function stop(child: ChildProcess) {
  // `script` runs the CLI in its own session; signal the whole group so the CLI goes too.
  try {
    if (child.pid) process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

function finish(session: Session, state: SignIn) {
  session.state = state;
  session.endedAt = Date.now();
  if (session.child && session.child.exitCode === null) stop(session.child);
  session.child = null;
}

/**
 * Starts signing the account in to a server and resolves with the page to finish on. When the CLI
 * exits, the server is checked on its own, and `onDone` hears whether the account reaches it now.
 */
export function startSignIn(
  family: Family,
  account: Account,
  cwd: string,
  server: string,
  onDone: (ok: boolean) => void,
): Promise<string> {
  const key = sessionKey(family, account, server);
  const current = sessions.get(key);
  if (current?.state.state === "waiting" && current.state.url)
    return Promise.resolve(current.state.url);
  if (current?.child) stop(current.child);

  const child = spawnLogin(family, account, cwd, server);
  const session: Session = {
    child,
    state: { state: "waiting", url: null, error: null },
    endedAt: null,
  };
  sessions.set(key, session);
  let output = "";

  return new Promise<string>((resolve, reject) => {
    const urlTimer = setTimeout(() => {
      const message = `The ${family} CLI didn't print a sign-in page within ${URL_WAIT_MS / 1000} seconds.`;
      finish(session, { state: "failed", url: null, error: message });
      reject(new Error(message));
    }, URL_WAIT_MS);
    const browserTimer = setTimeout(() => {
      if (sessions.get(key) === session && session.state.state === "waiting")
        finish(session, {
          state: "failed",
          url: null,
          error: "Gave up waiting for the browser after 10 minutes.",
        });
    }, BROWSER_WAIT_MS);

    const onData = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (session.state.url) return;
      const url = loginUrlFrom(output);
      if (!url) return;
      session.state = { state: "waiting", url, error: null };
      clearTimeout(urlTimer);
      resolve(url);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);

    child.on("error", (error) => {
      clearTimeout(urlTimer);
      clearTimeout(browserTimer);
      finish(session, { state: "failed", url: null, error: error.message });
      reject(error);
    });

    child.on("exit", () => {
      clearTimeout(urlTimer);
      clearTimeout(browserTimer);
      if (sessions.get(key) !== session || session.endedAt) return;
      session.child = null;
      if (!session.state.url) {
        const tail = stripTerminal(output).trim().slice(-300);
        finish(session, { state: "failed", url: null, error: tail || "The CLI exited." });
        reject(new Error(tail || "The CLI exited before printing a sign-in page."));
        return;
      }
      // The CLI's exit code doesn't survive `script` everywhere, so ask about the server instead.
      void checkOneServer(family, account, cwd, server)
        .then(({ ok, detail }) => {
          finish(
            session,
            ok
              ? { state: "done", url: null, error: null }
              : { state: "failed", url: null, error: detail ?? "The sign-in didn't take." },
          );
          onDone(ok);
        })
        .catch((error: unknown) => {
          finish(session, {
            state: "failed",
            url: null,
            error: error instanceof Error ? error.message : String(error),
          });
          onDone(false);
        });
    });
  });
}

export function cancelSignIn(family: Family, account: Account, server: string) {
  const key = sessionKey(family, account, server);
  const session = sessions.get(key);
  if (!session) return;
  if (session.child) stop(session.child);
  sessions.delete(key);
}
