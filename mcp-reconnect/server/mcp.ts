import type { RpcInput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { accountFor, type Account, type Family } from "../shared/accounts";
import { codexApps, codexServers } from "../shared/codex";
import type {
  cancelSignIn,
  ChatMcp,
  checkChat,
  ignoreServer,
  reconnectChat,
  reconnectPlan,
  ServerRow,
  startSignIn,
} from "../shared/contracts";
import { mergeClaude, type MergedServer } from "../shared/merge";
import { zeroSubState } from "./accounts";
import { claudeRecorded, readCodexLog, transcriptPath } from "./logs";
import {
  freshLive,
  isChecking,
  liveKey,
  liveResult,
  refreshInBackground,
  refreshLive,
} from "./live";
import { codexHome, pluginDataDir } from "./paths";
import * as signIns from "./sign-in";

type Paseo = PluginHandlerContext["paseo"];

const PAGE_LIMIT = 200;
const REOPEN_WAIT_MS = 30_000;
/** A popover opened on a chat checks again when the last check is older than this. */
const CHECK_MAX_AGE_MS = 60_000;
/** Chats used lately are checked in the background this often, so their pills stay right. */
const BACKGROUND_MAX_AGE_MS = 10 * 60_000;
const RECENT_MS = 30 * 60_000;
// Codex's check only reads config and saved sign-ins, so it's cheap enough for every poll.
const CODEX_MAX_AGE_MS = 60_000;

/** When each chat's process last opened, from the session-open hook. */
const opened = new Map<string, number>();
/** Chats that finished a sign-in mid-turn and reconnect once idle. */
const reconnectQueue = new Set<string>();

export const recordOpen = (agentId: string) => opened.set(agentId, Date.now());

const ignoredPath = () => join(pluginDataDir(), "ignored.json");

async function allPages<Item>(
  fetch: (
    cursor: string | undefined,
  ) => Promise<{ entries: Item[]; pageInfo: { hasMore: boolean; nextCursor: string | null } }>,
): Promise<Item[]> {
  const items: Item[] = [];
  let cursor: string | undefined;
  do {
    const page = await fetch(cursor);
    items.push(...page.entries);
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return items;
}

const familyOf = (provider: string): Family | null =>
  provider.startsWith("claude") ? "claude" : provider.startsWith("codex") ? "codex" : null;

async function openChats(paseo: Paseo) {
  const state = await zeroSubState();
  const chats = [];
  for (const { agent } of await allPages((cursor) =>
    paseo.agents.list({ page: { limit: PAGE_LIMIT, cursor } }),
  )) {
    const family = familyOf(agent.provider);
    if (agent.archivedAt || !agent.workspaceId || !family) continue;
    chats.push({
      ...agent,
      workspaceId: agent.workspaceId,
      family,
      account: accountFor(state, agent.id, family),
    });
  }
  return chats;
}
type Chat = Awaited<ReturnType<typeof openChats>>[number];

async function findChat(paseo: Paseo, agentId: string): Promise<Chat> {
  const chat = (await openChats(paseo)).find((candidate) => candidate.id === agentId);
  if (!chat) throw new Error("That chat isn't an open Claude or Codex chat.");
  return chat;
}

const withSignIns = (chat: Chat, servers: MergedServer[]): ServerRow[] =>
  servers.map((server) => ({
    ...server,
    signIn: signIns.signInState(chat.family, chat.account, server.name),
  }));

const accountView = (account: Account): ChatMcp["account"] => ({
  id: account.id,
  label: account.label,
  email: account.email,
});

/** The chat's servers, from its own record and the latest live check of its account. */
async function chatView(chat: Chat): Promise<ChatMcp | null> {
  const key = liveKey(chat.family, chat.account, chat.cwd);
  const sessionId = chat.persistence?.sessionId;
  const base = {
    agentId: chat.id,
    workspaceId: chat.workspaceId,
    provider: chat.family,
    account: accountView(chat.account),
    checking: isChecking(key),
    reconnectQueued: reconnectQueue.has(chat.id),
  };
  if (chat.family === "codex") {
    if (!sessionId) return null;
    const log = await readCodexLog(chat.id, chat.account.home ?? codexHome(), sessionId);
    if (!log) return null;
    const live = await freshLive("codex", chat.account, chat.cwd, CODEX_MAX_AGE_MS);
    const servers = codexServers(log, live.codex ?? [], opened.get(chat.id) ?? null);
    return {
      ...base,
      recordedAt: log.activeAt ?? log.startedAt,
      checkedAt: live.codex ? live.at : null,
      checkError: live.error,
      servers: withSignIns(
        chat,
        servers.map((server) => ({ ...server, reconnectFixes: false })),
      ),
      apps: codexApps(log),
    };
  }
  const record = sessionId
    ? await claudeRecorded(chat.id, transcriptPath(chat.cwd, sessionId))
    : null;
  const live = liveResult(key);
  const liveSnapshot = live?.claude ? { at: live.at, servers: live.claude } : null;
  if (!record && !liveSnapshot && !base.checking) return null;
  return {
    ...base,
    recordedAt: record?.at ?? null,
    checkedAt: liveSnapshot?.at ?? null,
    checkError: live?.error ?? null,
    servers: withSignIns(chat, mergeClaude(record, liveSnapshot)),
    apps: [],
  };
}

async function reload(paseo: Paseo, agentId: string): Promise<boolean> {
  const requestedAt = Date.now();
  await paseo.agents.ref(agentId).reload();
  // The session-open hook fires when the new process opens, which is the proof it restarted.
  const deadline = Date.now() + REOPEN_WAIT_MS;
  while ((opened.get(agentId) ?? 0) < requestedAt && Date.now() < deadline)
    await new Promise((done) => setTimeout(done, 250));
  return (opened.get(agentId) ?? 0) >= requestedAt;
}

const recentlyUsed = (chat: Chat) =>
  Date.now() - Date.parse(chat.lastUserMessageAt ?? chat.updatedAt ?? "") < RECENT_MS;

export async function listChats(_input: unknown, { paseo }: { paseo: Paseo }) {
  const chats: ChatMcp[] = [];
  for (const chat of await openChats(paseo)) {
    if (reconnectQueue.has(chat.id) && chat.status !== "running") {
      reconnectQueue.delete(chat.id);
      void reload(paseo, chat.id).catch((error: unknown) =>
        console.error("[mcp-reconnect] couldn't reconnect after a sign-in", error),
      );
    }
    if (chat.family === "claude" && recentlyUsed(chat))
      refreshInBackground("claude", chat.account, chat.cwd, BACKGROUND_MAX_AGE_MS);
    const view = await chatView(chat);
    if (view) chats.push(view);
  }
  return { chats, ignored: await readIgnored() };
}

export async function checkChatNow(
  { agentId, force }: RpcInput<typeof checkChat>,
  { paseo }: { paseo: Paseo },
) {
  const chat = await findChat(paseo, agentId);
  if (force) await refreshLive(chat.family, chat.account, chat.cwd);
  else await freshLive(chat.family, chat.account, chat.cwd, CHECK_MAX_AGE_MS);
  const view = await chatView(chat);
  if (!view) throw new Error("Nothing is recorded for this chat yet.");
  return { chat: view };
}

const PARENT_LABEL = "paseo.parent-agent-id";

/**
 * The chat's child chats whose process is open: a closed one starts with fresh servers anyway.
 */
async function childChats(paseo: Paseo, agentId: string) {
  return (await allPages((cursor) => paseo.agents.list({ page: { limit: PAGE_LIMIT, cursor } })))
    .map((entry) => entry.agent)
    .filter(
      (agent) =>
        agent.labels?.[PARENT_LABEL] === agentId && !agent.archivedAt && agent.status !== "closed",
    )
    .map((agent) => ({
      id: agent.id,
      title: agent.title ?? "Untitled chat",
      busy: agent.status === "running",
    }));
}

export async function planReconnect(
  { agentId }: RpcInput<typeof reconnectPlan>,
  { paseo }: { paseo: Paseo },
) {
  const [items, children] = await Promise.all([
    paseo.agents.ref(agentId).backgroundWork.list({ timeout: 10_000 }),
    childChats(paseo, agentId),
  ]);
  return {
    background: items.map((item) => ({
      kind: item.kind,
      description: item.description ?? item.command ?? item.kind,
    })),
    children,
  };
}

export async function reconnect(
  { agentId, withChildren }: RpcInput<typeof reconnectChat>,
  { paseo }: { paseo: Paseo },
) {
  const chat = await findChat(paseo, agentId);
  if (chat.status === "running")
    throw new Error(
      "The chat is mid-turn, and restarting it would cut the turn off. Wait for it to finish.",
    );
  const children = withChildren ? await childChats(paseo, chat.id) : [];
  const idle = children.filter((child) => !child.busy);
  const [reopened] = await Promise.all([
    reload(paseo, chat.id),
    ...idle.map((child) =>
      reload(paseo, child.id).catch((error: unknown) => {
        console.error(`[mcp-reconnect] couldn't reconnect child chat ${child.id}`, error);
        return false;
      }),
    ),
  ]);
  await refreshLive(chat.family, chat.account, chat.cwd);
  const view = await chatView(chat);
  if (!view) throw new Error("Nothing is recorded for this chat yet.");
  return {
    reopened,
    chat: view,
    childrenReconnected: idle.length,
    childrenSkipped: children.filter((child) => child.busy).map((child) => child.title),
  };
}

export async function beginSignIn(
  { agentId, server }: RpcInput<typeof startSignIn>,
  { paseo }: { paseo: Paseo },
) {
  const chat = await findChat(paseo, agentId);
  const url = await signIns.startSignIn(chat.family, chat.account, chat.cwd, server, (ok) => {
    void refreshLive(chat.family, chat.account, chat.cwd);
    if (!ok) return;
    // The chat's process won't pick up the new sign-in by itself.
    void findChat(paseo, chat.id)
      .then((current) => {
        if (current.status === "running") reconnectQueue.add(chat.id);
        else return reload(paseo, chat.id);
      })
      .catch((error: unknown) =>
        console.error("[mcp-reconnect] couldn't reconnect after a sign-in", error),
      );
  });
  return { url };
}

export async function endSignIn(
  { agentId, server }: RpcInput<typeof cancelSignIn>,
  { paseo }: { paseo: Paseo },
) {
  const chat = await findChat(paseo, agentId);
  signIns.cancelSignIn(chat.family, chat.account, server);
  return { ok: true as const };
}

export async function readIgnored(): Promise<string[]> {
  try {
    return JSON.parse(await readFile(ignoredPath(), "utf8")) as string[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function setIgnored({ name, ignored }: RpcInput<typeof ignoreServer>) {
  const current = new Set(await readIgnored());
  if (ignored) current.add(name);
  else current.delete(name);
  const list = [...current].sort();
  await mkdir(pluginDataDir(), { recursive: true });
  await writeFile(`${ignoredPath()}.tmp`, JSON.stringify(list));
  await rename(`${ignoredPath()}.tmp`, ignoredPath());
  return { ignored: list };
}
