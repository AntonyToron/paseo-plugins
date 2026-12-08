import { describe, expect, it } from "vitest";
import { pillText } from "../client/summary";
import { accountEnv, accountFor, type ZeroSubState } from "../shared/accounts";
import type { ChatMcp, ServerRow } from "../shared/contracts";
import { loginUrlFrom, parseMcpGet, parseMcpList, problemsFromTranscriptLine } from "../shared/mcp";
import { mergeClaude } from "../shared/merge";

// From Claude Code 2.1.337.
const LIST = [
  "Checking MCP server health…",
  "",
  "claude.ai Zite MCP: https://mcp.fillout.com/mcp - ! Needs authentication",
  "plugin:slack:slack: https://mcp.slack.com/mcp (HTTP) - ✔ Connected",
  "mcp-clickhouse: /opt/homebrew/bin/uv run --with mcp-clickhouse --python 3.10 mcp-clickhouse - ✔ Connected",
  "aws-mcp: uvx mcp-proxy-for-aws@latest https://aws-mcp.us-east-1.api.aws/mcp - ! Connected · tools fetch failed — No AWS credentials available.",
  "github: https://api.githubcopilot.com/mcp (HTTP) - ✘ Failed to connect — Server rejected the configured Authorization header (HTTP 401) - token expired",
].join("\n");

describe("parseMcpList", () => {
  it("reads each server's state, with colons in names and dashes in reasons", () => {
    expect(parseMcpList(LIST)).toEqual([
      { name: "claude.ai Zite MCP", state: "needs-auth", detail: null },
      { name: "plugin:slack:slack", state: "connected", detail: null },
      { name: "mcp-clickhouse", state: "connected", detail: null },
      { name: "aws-mcp", state: "failed", detail: "No AWS credentials available." },
      {
        name: "github",
        state: "failed",
        detail: "Server rejected the configured Authorization header (HTTP 401) - token expired",
      },
    ]);
  });
});

describe("parseMcpGet", () => {
  it("reads the Status line", () => {
    const get = (status: string) =>
      parseMcpGet(`zite-admin:\n  Scope: User config\n  Status: ${status}\n  Type: http\n`);
    expect(get("! Needs authentication")).toEqual({ state: "needs-auth", detail: null });
    expect(get("✔ Connected")).toEqual({ state: "connected", detail: null });
    expect(parseMcpGet("no such server")).toBeNull();
  });
});

describe("loginUrlFrom", () => {
  it("finds the sign-in page through terminal escapes", () => {
    const output =
      '\u001b[1GStarting authentication for "zite-admin"…\r\nVisit this URL to authorize:\r\n  https://example.cloudflareaccess.com/oauth/authorization?response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A53554%2Fcallback&state=abc\u001b[0J\r\n';
    expect(loginUrlFrom(output)).toBe(
      "https://example.cloudflareaccess.com/oauth/authorization?response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A53554%2Fcallback&state=abc",
    );
    expect(loginUrlFrom("Starting authentication…")).toBeNull();
  });
});

describe("problemsFromTranscriptLine", () => {
  it("reads the servers Claude recorded as needing sign-in, failed or still connecting", () => {
    const line = JSON.stringify({
      timestamp: "2026-11-22T16:07:02.972Z",
      attachment: {
        type: "deferred_tools_delta",
        needsAuthMcpServers: ["notion"],
        failedMcpServers: [{ name: "aws-mcp", errorCode: "-32603", error: "No AWS credentials" }],
        pendingMcpServers: ["github"],
      },
    });
    expect(problemsFromTranscriptLine(line)).toEqual({
      at: "2026-11-22T16:07:02.972Z",
      servers: [
        { name: "notion", state: "needs-auth", detail: null },
        { name: "aws-mcp", state: "failed", detail: "No AWS credentials" },
        { name: "github", state: "pending", detail: null },
      ],
    });
    expect(problemsFromTranscriptLine('{"type":"user"}')).toBeNull();
  });
});

describe("mergeClaude", () => {
  const record = {
    at: "2026-12-08T10:00:00.000Z",
    servers: [
      { name: "zite-admin", state: "needs-auth" as const, detail: null },
      { name: "notion", state: "needs-auth" as const, detail: null },
    ],
  };
  const live = {
    at: "2026-12-08T11:00:00.000Z",
    servers: [
      { name: "zite-admin", state: "needs-auth" as const, detail: null },
      { name: "notion", state: "connected" as const, detail: null },
      { name: "github", state: "failed" as const, detail: "HTTP 401" },
      { name: "linear", state: "connected" as const, detail: null },
    ],
  };

  it("takes the live check, and flags servers the chat still has down", () => {
    expect(mergeClaude(record, live)).toEqual([
      { name: "zite-admin", state: "needs-auth", detail: null, reconnectFixes: false },
      { name: "notion", state: "connected", detail: null, reconnectFixes: true },
      { name: "github", state: "failed", detail: "HTTP 401", reconnectFixes: false },
      { name: "linear", state: "connected", detail: null, reconnectFixes: false },
    ]);
  });

  it("keeps what the chat recorded after the check, and the record alone before any check", () => {
    const later = { ...record, at: "2026-12-08T12:00:00.000Z" };
    expect(mergeClaude(later, live).find((server) => server.name === "notion")).toMatchObject({
      state: "needs-auth",
      reconnectFixes: false,
    });
    expect(mergeClaude(record, null).map((server) => server.name)).toEqual([
      "zite-admin",
      "notion",
    ]);
  });
});

describe("accounts", () => {
  const state: ZeroSubState = {
    accounts: [
      { id: "claude-main", family: "claude", label: "work", kind: "main", home: null },
      {
        id: "claude-2",
        family: "claude",
        label: "personal",
        email: "me@example.com",
        kind: "managed",
        home: "/h/claude-2",
      },
    ],
    defaults: { claude: "claude-main" },
    bindings: { a1: { accountId: "claude-2" } },
    sessions: { a2: { accountId: "claude-2", family: "claude" } },
  };

  it("finds a chat's account from its live process, its binding, then the default", () => {
    expect(accountFor(state, "a2", "claude").label).toBe("personal");
    expect(accountFor(state, "a1", "claude").label).toBe("personal");
    expect(accountFor(state, "a3", "claude").label).toBe("work");
    expect(accountFor(null, "a3", "claude").id).toBeNull();
  });

  it("points the CLI at the account's home, and clears it for the CLI's own login", () => {
    const base = { PATH: "/bin", CLAUDE_CONFIG_DIR: "/elsewhere", CLAUDE_CODE_OAUTH_TOKEN: "t" };
    const managed = accountEnv(accountFor(state, "a2", "claude"), "claude", base);
    expect(managed).toMatchObject({
      CLAUDE_CONFIG_DIR: "/h/claude-2",
      CLAUDE_SECURESTORAGE_CONFIG_DIR: "/h/claude-2",
      CLAUDE_CODE_OAUTH_TOKEN: "",
    });
    const main = accountEnv(accountFor(state, "a3", "claude"), "claude", base);
    expect(main.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(accountEnv(accountFor(null, "a3", "claude"), "claude", base)).toEqual(base);
  });
});

describe("pillText", () => {
  const row = (overrides: Partial<ServerRow> & Pick<ServerRow, "name" | "state">): ServerRow => ({
    detail: null,
    reconnectFixes: false,
    signIn: null,
    ...overrides,
  });
  const chat = (servers: ServerRow[]): ChatMcp => ({
    agentId: "a",
    workspaceId: "w",
    provider: "claude",
    account: { id: "claude-2", label: "personal", email: null },
    recordedAt: null,
    checkedAt: new Date().toISOString(),
    checking: false,
    checkError: null,
    servers,
    apps: [],
    reconnectQueued: false,
  });
  const notion = row({ name: "notion", state: "needs-auth" });
  const aws = row({ name: "aws-mcp", state: "failed", detail: "no creds" });
  const linear = row({ name: "linear", state: "connected", reconnectFixes: true });

  it("counts what needs you, by account, leaving out ignored servers", () => {
    expect(pillText(chat([notion, aws, linear]), null, new Set())).toMatchObject({
      label: "MCP · 3",
      title: "MCP servers on personal: 1 needs sign-in, 1 needs a reconnect, 1 failed",
    });
    expect(pillText(chat([notion, aws]), null, new Set(["notion", "aws-mcp"]))).toBeNull();
  });

  it("says when a sign-in is waiting on the browser", () => {
    const waiting = row({
      name: "zite-admin",
      state: "needs-auth",
      signIn: { state: "waiting", url: "https://x", error: null },
    });
    expect(pillText(chat([waiting]), null, new Set())).toMatchObject({ label: "MCP …" });
  });

  it("shows progress, then a recent result even when nothing is wrong", () => {
    expect(pillText(chat([]), { kind: "reconnecting" }, new Set())?.label).toBe("MCP …");
    expect(
      pillText(chat([]), { kind: "done", at: Date.now(), reopened: true }, new Set()),
    ).toMatchObject({ label: "MCP ✓" });
    expect(
      pillText(chat([]), { kind: "done", at: Date.now() - 10 * 60_000, reopened: true }, new Set()),
    ).toBeNull();
  });
});
