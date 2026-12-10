import type {
  PluginAgentCommandContext,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import { actions, McpPopover } from "./client/popover";
import {
  activityOf,
  allAgentIds,
  chatOf,
  ignoredServers,
  setActivity,
  setChat,
  setChats,
  setIgnored,
} from "./client/store";
import { pillText, RESULT_SHOWN_MS, type PillText } from "./client/summary";
import {
  cancelSignIn,
  checkChat,
  ignoreServer,
  listChatMcp,
  reconnectChat,
  reconnectPlan,
  startSignIn,
  type ChatMcp,
} from "./shared/contracts";

const POLL_MS = 10_000;
/** While a sign-in or check is under way, so its result shows soon after it lands. */
const BUSY_POLL_MS = 2_000;

const busy = (chats: readonly ChatMcp[]) =>
  chats.some(
    (chat) =>
      chat.checking ||
      chat.reconnectQueued ||
      chat.servers.some((server) => server.signIn && server.signIn.state !== "failed"),
  );

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * A pill on each chat whose MCP servers need you: failed, waiting for a sign-in, or fixed on the
 * account but still down in the chat, leaving out servers you've chosen to ignore. While a
 * reconnect, check or sign-in runs, and for a while after, the pill shows what it's doing.
 */
export default function contribute(client: PluginClientContext) {
  const pills = new Map<string, { registration: PluginButtonRegistration; text: PillText }>();
  const workspaces = new Map<string, string>();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const reconcile = () => {
    const ignored = ignoredServers();
    for (const agentId of allAgentIds()) {
      const chat = chatOf(agentId);
      if (chat) workspaces.set(agentId, chat.workspaceId);
      const workspaceId = workspaces.get(agentId);
      const text = pillText(chat, activityOf(agentId), ignored);
      const existing = pills.get(agentId);
      if (!text || !workspaceId) {
        existing?.registration.remove();
        pills.delete(agentId);
        continue;
      }
      if (existing) {
        if (JSON.stringify(existing.text) !== JSON.stringify(text))
          existing.registration.update(text);
        existing.text = text;
        continue;
      }
      const registration = client.addComposerPill({
        id: "mcp-status",
        workspaceId,
        agentId,
        button: { ...text, behavior: { kind: "popover", Content: McpPopover } },
      });
      pills.set(agentId, { registration, text });
    }
    for (const [agentId, pill] of pills) {
      if (allAgentIds().has(agentId)) continue;
      pill.registration.remove();
      pills.delete(agentId);
    }
  };

  const schedule = (ms: number) => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void poll(), ms);
  };

  const poll = async () => {
    let next = POLL_MS;
    try {
      const { chats, ignored } = await client.rpc(listChatMcp, {});
      if (stopped) return;
      if (busy(chats)) next = BUSY_POLL_MS;
      setChats(chats, ignored);
      // Results expire into the plain recorded state.
      for (const agentId of allAgentIds()) {
        const activity = activityOf(agentId);
        if (
          activity &&
          (activity.kind === "done" || activity.kind === "error") &&
          Date.now() - activity.at > RESULT_SHOWN_MS
        )
          setActivity(agentId, null);
      }
      reconcile();
    } catch (error) {
      console.error("[mcp-reconnect] couldn't read the chats' MCP state", error);
    }
    schedule(next);
  };

  /** The check a popover runs as it opens: no pill change of its own, since it's routine. */
  const quietCheck = async (agentId: string) => {
    try {
      const { chat } = await client.rpc(checkChat, { agentId });
      setChat(chat);
      reconcile();
    } catch (error) {
      console.error("[mcp-reconnect] couldn't check the chat's servers", error);
    }
  };

  const run = async (
    agentId: string,
    workspaceId: string,
    kind: "reconnecting" | "checking",
    withChildren = false,
  ) => {
    if (activityOf(agentId)?.kind === "reconnecting" || activityOf(agentId)?.kind === "checking")
      return;
    workspaces.set(agentId, workspaceId);
    setActivity(agentId, { kind });
    reconcile();
    try {
      if (kind === "reconnecting") {
        const { reopened, chat, childrenReconnected, childrenSkipped } = await client.rpc(
          reconnectChat,
          { agentId, withChildren },
        );
        setChat(chat);
        setActivity(agentId, {
          kind: "done",
          at: Date.now(),
          reopened,
          children: withChildren
            ? { reconnected: childrenReconnected, skipped: childrenSkipped }
            : undefined,
        });
      } else {
        const { chat } = await client.rpc(checkChat, { agentId, force: true });
        setChat(chat);
        setActivity(agentId, { kind: "done", at: Date.now(), reopened: null });
      }
    } catch (error) {
      setActivity(agentId, { kind: "error", at: Date.now(), message: errorText(error) });
    }
    reconcile();
  };

  actions.current = {
    reconnect: (agentId, workspaceId, withChildren) =>
      void run(agentId, workspaceId, "reconnecting", withChildren),
    plan: (agentId) => client.rpc(reconnectPlan, { agentId }),
    check: (agentId, workspaceId, force) =>
      void (force ? run(agentId, workspaceId, "checking") : quietCheck(agentId)),
    ignore: (name, ignored) => {
      void client
        .rpc(ignoreServer, { name, ignored })
        .then((result) => {
          setIgnored(result.ignored);
          reconcile();
        })
        .catch((error: unknown) =>
          console.error("[mcp-reconnect] couldn't save the ignore", error),
        );
    },
    signIn: async (agentId, server) => {
      const { url } = await client.rpc(startSignIn, { agentId, server });
      schedule(BUSY_POLL_MS);
      return url;
    },
    cancelSignIn: (agentId, server) => {
      void client
        .rpc(cancelSignIn, { agentId, server })
        .then(() => poll())
        .catch((error: unknown) =>
          console.error("[mcp-reconnect] couldn't cancel the sign-in", error),
        );
    },
  };

  const removeCommand = client.addSlashCommand({
    name: "mcp-reconnect",
    description:
      "Restart this chat's Claude or Codex process so every MCP server reconnects; `all` restarts its idle child chats too",
    argumentHint: "[all]",
    context: "agent",
    // The pill above the composer shows progress and the result; the command returns at once.
    onSubmit: ({ agent, workspace, args }: PluginAgentCommandContext & { args: string }) => {
      if (agent.status === "running")
        throw new Error(
          "The chat is mid-turn, and restarting it would cut the turn off. Wait for it to finish.",
        );
      void run(agent.id, workspace.id, "reconnecting", args.trim() === "all");
    },
  });

  void poll();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    removeCommand();
    actions.current = null;
    for (const pill of pills.values()) pill.registration.remove();
    pills.clear();
  };
}
