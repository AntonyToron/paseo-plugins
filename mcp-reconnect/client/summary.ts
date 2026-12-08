import type { ChatMcp, ServerRow } from "../shared/contracts";
import type { Activity } from "./store";

/** How long a finished reconnect or check keeps its pill, so the result can be read. */
export const RESULT_SHOWN_MS = 2 * 60_000;

export interface Groups {
  needsSignIn: ServerRow[];
  /** Fine on the account, still down in this chat. */
  reconnectFixes: ServerRow[];
  failed: ServerRow[];
  starting: ServerRow[];
  connected: ServerRow[];
  ignored: ServerRow[];
}

export function groupServers(chat: ChatMcp | null, ignored: ReadonlySet<string>): Groups {
  const groups: Groups = {
    needsSignIn: [],
    reconnectFixes: [],
    failed: [],
    starting: [],
    connected: [],
    ignored: [],
  };
  for (const server of chat?.servers ?? []) {
    // A sign-in under way stays in view even once it's done, until the chat has reconnected.
    if (ignored.has(server.name) && !server.signIn) {
      if (server.state !== "connected") groups.ignored.push(server);
      else groups.connected.push(server);
    } else if (server.reconnectFixes) groups.reconnectFixes.push(server);
    else if (server.state === "needs-auth" || server.signIn?.state === "waiting")
      groups.needsSignIn.push(server);
    else if (server.state === "failed") groups.failed.push(server);
    else if (server.state === "pending") groups.starting.push(server);
    else groups.connected.push(server);
  }
  for (const list of Object.values(groups) as ServerRow[][])
    list.sort((a, b) => a.name.localeCompare(b.name));
  return groups;
}

const recent = (activity: Activity | null) =>
  activity &&
  (activity.kind === "reconnecting" ||
    activity.kind === "checking" ||
    Date.now() - activity.at < RESULT_SHOWN_MS);

export interface PillText {
  /** Short: composer pills cut off after about a dozen characters. */
  label: string;
  /** The tooltip, in full. */
  title: string;
  icon: string;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the pill says, or null when the chat has nothing worth a pill. */
export function pillText(
  chat: ChatMcp | null,
  activity: Activity | null,
  ignored: ReadonlySet<string>,
): PillText | null {
  if (activity?.kind === "reconnecting")
    return { label: "MCP …", title: "Reconnecting this chat's MCP servers", icon: "RefreshCw" };
  const groups = groupServers(chat, ignored);
  const signingIn = groups.needsSignIn.filter((server) => server.signIn?.state === "waiting");
  if (signingIn.length)
    return {
      label: "MCP …",
      title: `Finish signing in to ${signingIn.map((server) => server.name).join(", ")} in your browser`,
      icon: "RefreshCw",
    };
  const problems = groups.needsSignIn.length + groups.reconnectFixes.length + groups.failed.length;
  if (problems) {
    const parts = [
      groups.needsSignIn.length &&
        count(groups.needsSignIn.length, "needs sign-in", "need sign-in"),
      groups.reconnectFixes.length &&
        count(groups.reconnectFixes.length, "needs a reconnect", "need a reconnect"),
      groups.failed.length && `${groups.failed.length} failed`,
    ].filter(Boolean);
    return {
      label: `MCP · ${problems}`,
      title: `MCP servers on ${chat?.account.label}: ${parts.join(", ")}`,
      icon: "Unplug",
    };
  }
  if (chat?.reconnectQueued)
    return { label: "MCP …", title: "Reconnects when this turn ends", icon: "RefreshCw" };
  if (!recent(activity)) return null;
  if (activity?.kind === "error")
    return { label: "MCP ✗", title: `MCP: ${activity.message}`, icon: "Unplug" };
  if (activity?.kind === "done") {
    if (activity.reopened === false)
      return { label: "MCP ?", title: "The reconnect wasn't confirmed", icon: "Unplug" };
    if (groups.starting.length)
      return {
        label: "MCP …",
        title: `Still connecting: ${groups.starting.map((server) => server.name).join(", ")}`,
        icon: "RefreshCw",
      };
    return { label: "MCP ✓", title: "Every MCP server is up", icon: "PlugZap" };
  }
  return null;
}

export const ago = (iso: string | number) => {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return seconds < 5 ? "just now" : `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
};
