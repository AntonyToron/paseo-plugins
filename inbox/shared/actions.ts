import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export interface QuickAction {
  id: string;
  label: string;
  /** What the chat is sent, in the words you'd type. */
  text: (pr: { number: number } | null) => string;
  needsPullRequest: boolean;
}

/** The asks you repeat to chats, each one click from the chat's Actions pill. */
export const QUICK_ACTIONS: readonly QuickAction[] = [
  {
    id: "merge-dev",
    label: "Merge latest dev",
    needsPullRequest: true,
    text: (pr) =>
      `Merge the latest dev into PR #${pr?.number}'s branch, resolve any conflicts, push, and get CI green. Tell me what conflicted and how you resolved it.`,
  },
  {
    id: "fleet-review",
    label: "Re-review with sub-agents",
    needsPullRequest: true,
    text: (pr) =>
      `Re-review PR #${pr?.number} with a few independent sub-agent reviewers, verify each finding against the code, and fix the real ones. If you're confident it's ready, mark it ready for review (don't add reviewers), and tell me what they found.`,
  },
  {
    id: "squash-when-green",
    label: "Squash merge when green",
    needsPullRequest: true,
    text: (pr) =>
      `Wait for CI on PR #${pr?.number} to go green, then squash merge it. If a check fails, fix it first and tell me what broke.`,
  },
  {
    id: "merged",
    label: "I merged it, what's next?",
    needsPullRequest: true,
    text: (pr) => `I merged PR #${pr?.number}. What's next?`,
  },
  {
    id: "ask-me",
    label: "Ask me questions",
    needsPullRequest: false,
    text: () =>
      "Before going further, ask me questions about anything you decided without me, or that I might not have seen or fully understood. Give each a few options and your recommendation.",
  },
  {
    id: "catch-up",
    label: "Catch me up",
    needsPullRequest: false,
    text: () =>
      "Catch me up in a few lines: where we left off, what's done, what's still open, and what you need from me.",
  },
];

export interface ChatArtifact {
  url: string;
  title: string;
  at: string;
}

const ARTIFACT_URL = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]+/;
const isPublish = (name: string, input: Record<string, unknown>) =>
  name.startsWith("mcp__claude-artifacts__publish") ||
  (name === "Artifact" && (input.action === undefined || input.action === "publish"));

interface ContentPart {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
}

/**
 * Collects the pages a Claude chat published, from its transcript a line at a time: a publish
 * call's result names the page's link, and its title comes from the result or the call.
 */
export class ArtifactScanner {
  private readonly calls = new Map<string, string>();
  readonly found = new Map<string, ChatArtifact>();

  read(line: string): void {
    if (!line.includes("rtifact")) return;
    let record: { timestamp?: string; message?: { content?: unknown } };
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      return;
    }
    const parts = record.message?.content;
    if (!Array.isArray(parts)) return;
    for (const part of parts as ContentPart[]) {
      if (
        part.type === "tool_use" &&
        part.id &&
        part.name &&
        isPublish(part.name, part.input ?? {})
      ) {
        const input = part.input ?? {};
        const fromPath =
          typeof input.file_path === "string" ? input.file_path.split("/").pop() : "";
        this.calls.set(part.id, typeof input.title === "string" ? input.title : (fromPath ?? ""));
      } else if (
        part.type === "tool_result" &&
        part.tool_use_id &&
        this.calls.has(part.tool_use_id)
      ) {
        const text = JSON.stringify(part.content ?? "");
        const url = ARTIFACT_URL.exec(text)?.[0];
        if (!url) continue;
        const title =
          /\\"title\\":\\"([^"\\]+)/.exec(text)?.[1] ?? this.calls.get(part.tool_use_id);
        const previous = this.found.get(url);
        this.found.set(url, {
          url,
          title: title || previous?.title || "Untitled page",
          at: record.timestamp ?? previous?.at ?? "",
        });
      }
    }
  }

  newestFirst(): ChatArtifact[] {
    return [...this.found.values()].sort((a, b) => b.at.localeCompare(a.at));
  }
}

const agentRef = z.object({ agentId: z.string().min(1) });

/** The open chats that get an Actions pill, with the PR their workspace has, if any. */
export const listActionChats = defineRpc({
  name: "actions.chats",
  input: z.object({}),
  output: z.object({
    chats: z.array(
      z.object({
        agentId: z.string(),
        workspaceId: z.string(),
        pullRequest: z.object({ repo: z.string(), number: z.number() }).nullable(),
      }),
    ),
  }),
});

export const listChatArtifacts = defineRpc({
  name: "actions.artifacts",
  input: agentRef,
  output: z.object({
    artifacts: z.array(z.object({ url: z.string(), title: z.string(), at: z.string() })),
  }),
});

/** Sends a quick action to the chat, or holds it until the chat's turn ends. */
export const sendQuickAction = defineRpc({
  name: "actions.send",
  input: agentRef.extend({ actionId: z.string() }),
  output: z.object({ queued: z.boolean() }),
});
