import type { McpServerStatus } from "./mcp";

export interface Snapshot {
  at: string;
  servers: McpServerStatus[];
}

export type MergedServer = McpServerStatus & { reconnectFixes: boolean };

/**
 * One list from what the chat's Claude process last recorded (only servers with problems, written
 * whenever its tools change) and a live check of the account in the chat's folder (every server).
 *
 * The live check says what the account can reach now, so it decides each server's state, except
 * where the chat recorded something after it. A server the chat still has down but the account
 * reaches is marked as fixed by reconnecting, since the chat's process won't pick it up by itself.
 */
export function mergeClaude(record: Snapshot | null, live: Snapshot | null): MergedServer[] {
  const recorded = new Map((record?.servers ?? []).map((server) => [server.name, server]));
  if (!live) return [...recorded.values()].map((server) => ({ ...server, reconnectFixes: false }));
  const recordIsNewer = Boolean(record && record.at > live.at);
  const merged: MergedServer[] = live.servers.map((server) => {
    const inChat = recorded.get(server.name);
    recorded.delete(server.name);
    if (inChat && recordIsNewer) return { ...inChat, reconnectFixes: false };
    const reconnectFixes =
      server.state === "connected" && Boolean(inChat) && inChat?.state !== "pending";
    return {
      ...server,
      detail: reconnectFixes ? (inChat?.detail ?? null) : server.detail,
      reconnectFixes,
    };
  });
  // Servers the live check doesn't list, such as ones the chat was started with by hand.
  for (const server of recorded.values()) merged.push({ ...server, reconnectFixes: false });
  return merged;
}
