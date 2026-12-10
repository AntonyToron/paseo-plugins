import { execCommand, type PluginServerContext } from "@getpaseo/plugin/server";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { neighboursPrompt, type Neighbour } from "../shared/neighbours";
import { worktreeNudge } from "../shared/worktree-nudge";

/** The checkout's root when `cwd` is a main checkout (not a linked worktree) with worktree setup in paseo.json. */
export async function mainCheckoutWithWorktreeSetup(cwd: string): Promise<string | null> {
  const { stdout } = await execCommand(
    "git",
    ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"],
    { cwd, timeout: 5_000 },
  ).catch(() => ({ stdout: "" }));
  const [root, gitDir, commonDir] = stdout.trim().split("\n");
  if (!root || !gitDir || gitDir !== commonDir) return null;
  try {
    const config = JSON.parse(await readFile(join(root, "paseo.json"), "utf8")) as {
      worktree?: unknown;
    };
    return config.worktree ? root : null;
  } catch {
    return null;
  }
}

type Paseo = Parameters<Parameters<PluginServerContext["addHook"]>[1]>[1]["paseo"];

/** The other open chats in the workspace, for `neighboursPrompt`. */
async function neighbours(paseo: Paseo, workspaceId: string, self: string): Promise<Neighbour[]> {
  const found: Neighbour[] = [];
  let cursor: string | undefined;
  do {
    const page = await paseo.agents.list({ page: { limit: 200, cursor } });
    for (const { agent } of page.entries) {
      if (agent.id === self || agent.workspaceId !== workspaceId || agent.archivedAt) continue;
      found.push({
        id: agent.id,
        title: agent.title ?? "Untitled chat",
        status: agent.status,
        activeAt: agent.lastUserMessageAt ?? agent.updatedAt ?? null,
      });
    }
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return found;
}

/** What a chat is told as it opens: where new branches go, and which chats sit beside it. */
export function addOpenPrompts(server: PluginServerContext) {
  return server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    if (request.background || request.purpose !== "interactive") return;
    const [checkout, beside] = await Promise.all([
      mainCheckoutWithWorktreeSetup(request.cwd),
      request.workspaceId
        ? neighbours(paseo, request.workspaceId, request.agentId).catch((error: unknown) => {
            console.error("[paseo-dash] couldn't list the workspace's chats", error);
            return [];
          })
        : [],
    ]);
    const added = [
      checkout ? worktreeNudge(checkout, request.provider) : null,
      neighboursPrompt(beside),
    ].filter((text): text is string => Boolean(text));
    if (!added.length) return;
    return { ...request, appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...added] };
  });
}
