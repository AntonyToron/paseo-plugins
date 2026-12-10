import type { RpcInput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  ArtifactScanner,
  QUICK_ACTIONS,
  type listChatArtifacts,
  type sendQuickAction,
} from "../shared/actions";
import { chatPullRequests } from "./chat-prs";

type Paseo = PluginHandlerContext["paseo"];

const PAGE_LIMIT = 200;
/** How often a held action checks whether its chat's turn has ended. */
const HOLD_CHECK_MS = 5_000;
const HOLD_LIMIT_MS = 60 * 60_000;

const familyOf = (provider: string) =>
  provider.startsWith("claude") ? "claude" : provider.startsWith("codex") ? "codex" : null;

async function openAgents(paseo: Paseo) {
  const agents = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ page: { limit: PAGE_LIMIT, cursor } });
    for (const { agent } of page.entries)
      if (!agent.archivedAt && agent.workspaceId && familyOf(agent.provider)) agents.push(agent);
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return agents;
}

/** Chats whose process is open (a closed chat gets its pill once you open it again). */
export async function actionChats(_input: unknown, { paseo }: { paseo: Paseo }) {
  const [agents, { chats: withPullRequests }] = await Promise.all([
    openAgents(paseo),
    chatPullRequests({}, { paseo }),
  ]);
  const pullRequests = new Map(withPullRequests.map((chat) => [chat.agentId, chat]));
  return {
    chats: agents
      .filter((agent) => agent.status !== "closed")
      .map((agent) => {
        const pr = pullRequests.get(agent.id);
        return {
          agentId: agent.id,
          workspaceId: agent.workspaceId ?? "",
          pullRequest: pr ? { repo: pr.repo, number: pr.number } : null,
        };
      }),
  };
}

// Every ZeroSub Claude home links `projects` back here, so one place finds every transcript.
const claudeHome = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
const transcriptPath = (cwd: string, sessionId: string) =>
  join(claudeHome(), "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);

const scans = new Map<string, { path: string; offset: number; scanner: ArtifactScanner }>();

/** Reads what the transcript gained since the last look, whole lines only. */
async function scanTranscript(agentId: string, path: string): Promise<ArtifactScanner | null> {
  let size: number;
  try {
    ({ size } = await stat(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let scan = scans.get(agentId);
  if (!scan || scan.path !== path || size < scan.offset) {
    scan = { path, offset: 0, scanner: new ArtifactScanner() };
    scans.set(agentId, scan);
  }
  if (size === scan.offset) return scan.scanner;
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(size - scan.offset);
    await handle.read(buffer, 0, buffer.length, scan.offset);
    const end = buffer.lastIndexOf(0x0a);
    if (end < 0) return scan.scanner;
    for (const line of buffer.subarray(0, end).toString("utf8").split("\n"))
      scan.scanner.read(line);
    scan.offset += end + 1;
  } finally {
    await handle.close();
  }
  return scan.scanner;
}

export async function chatArtifacts(
  { agentId }: RpcInput<typeof listChatArtifacts>,
  { paseo }: { paseo: Paseo },
) {
  const agent = (await openAgents(paseo)).find((candidate) => candidate.id === agentId);
  const sessionId = agent?.persistence?.sessionId;
  if (!agent || !sessionId || familyOf(agent.provider) !== "claude") return { artifacts: [] };
  const scanner = await scanTranscript(agent.id, transcriptPath(agent.cwd, sessionId));
  return { artifacts: scanner?.newestFirst() ?? [] };
}

const held = new Map<string, ReturnType<typeof setInterval>>();

/**
 * A message from you can't queue behind a running turn, only interrupt it, so an action sent to
 * a busy chat is held here and sent once the turn ends.
 */
export async function sendAction(
  { agentId, actionId }: RpcInput<typeof sendQuickAction>,
  { paseo }: { paseo: Paseo },
) {
  const action = QUICK_ACTIONS.find((candidate) => candidate.id === actionId);
  if (!action) throw new Error(`No quick action called ${actionId}.`);
  let pullRequest: { number: number } | null = null;
  if (action.needsPullRequest) {
    const { chats } = await chatPullRequests({}, { paseo });
    pullRequest = chats.find((chat) => chat.agentId === agentId) ?? null;
    if (!pullRequest) throw new Error("This chat's workspace has no PR.");
  }
  const text = action.text(pullRequest);
  const agent = paseo.agents.ref(agentId);
  const status = (await openAgents(paseo)).find((candidate) => candidate.id === agentId)?.status;
  if (status !== "running") {
    await agent.send(text);
    return { queued: false };
  }
  const key = `${agentId}:${actionId}`;
  if (held.has(key)) return { queued: true };
  const startedAt = Date.now();
  const timer = setInterval(() => {
    void (async () => {
      const current = (await openAgents(paseo)).find((candidate) => candidate.id === agentId);
      if (!current || Date.now() - startedAt > HOLD_LIMIT_MS) {
        clearInterval(timer);
        held.delete(key);
        return;
      }
      if (current.status === "running") return;
      clearInterval(timer);
      held.delete(key);
      await agent.send(text);
    })().catch((error: unknown) => {
      clearInterval(timer);
      held.delete(key);
      console.error("[paseo-inbox] couldn't send a held quick action", error);
    });
  }, HOLD_CHECK_MS);
  held.set(key, timer);
  return { queued: true };
}

export function stopHeldActions() {
  for (const timer of held.values()) clearInterval(timer);
  held.clear();
}
