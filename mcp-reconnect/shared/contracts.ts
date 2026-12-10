import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const mcpState = z.enum(["connected", "needs-auth", "failed", "pending"]);

export const signIn = z.object({
  state: z.enum(["waiting", "done", "failed"]),
  /** The page to finish signing in on, while waiting. */
  url: z.string().nullable(),
  error: z.string().nullable(),
});
export type SignIn = z.infer<typeof signIn>;

export const serverRow = z.object({
  name: z.string(),
  state: mcpState,
  /** Why it failed, when the CLI says. */
  detail: z.string().nullable(),
  /** Fine on the account now, but this chat's process still has it down: reconnecting fixes it. */
  reconnectFixes: z.boolean(),
  /** A sign-in started from here, until it's done and checked. */
  signIn: signIn.nullable(),
});
export type ServerRow = z.infer<typeof serverRow>;

export const chatMcp = z.object({
  agentId: z.string(),
  workspaceId: z.string(),
  provider: z.enum(["claude", "codex"]),
  /** The account the chat's process runs on: ZeroSub's, else the CLI's own login. */
  account: z.object({ id: z.string().nullable(), label: z.string(), email: z.string().nullable() }),
  /** When the chat's own process last recorded its servers (Claude's transcript, Codex's log). */
  recordedAt: z.string().nullable(),
  /** When the account's servers were last checked live in the chat's folder. */
  checkedAt: z.string().nullable(),
  checking: z.boolean(),
  checkError: z.string().nullable(),
  servers: z.array(serverRow),
  /** ChatGPT apps a Codex chat can use. */
  apps: z.array(z.string()),
  /** A sign-in finished while the chat was busy: it reconnects when the turn ends. */
  reconnectQueued: z.boolean(),
});
export type ChatMcp = z.infer<typeof chatMcp>;

const agentRef = z.object({ agentId: z.string().min(1) });
const serverRef = agentRef.extend({ server: z.string().min(1) });

/** The MCP state of every open Claude and Codex chat, and the servers you've chosen to ignore. */
export const listChatMcp = defineRpc({
  name: "mcp.chats",
  input: z.object({}),
  output: z.object({ chats: z.array(chatMcp), ignored: z.array(z.string()) }),
});

export const childChat = z.object({ id: z.string(), title: z.string(), busy: z.boolean() });

/** What a restart would touch: background work it stops, and the chat's child chats. */
export const reconnectPlan = defineRpc({
  name: "mcp.reconnect-plan",
  input: agentRef,
  output: z.object({
    background: z.array(z.object({ kind: z.string(), description: z.string() })),
    children: z.array(childChat),
  }),
});

/**
 * Restarts the chat's process, waits for it to reopen, then checks its servers. With
 * `withChildren`, its idle child chats restart too, so they pick up the same servers.
 */
export const reconnectChat = defineRpc({
  name: "mcp.reconnect",
  input: agentRef.extend({ withChildren: z.boolean().optional() }),
  output: z.object({
    reopened: z.boolean(),
    chat: chatMcp,
    childrenReconnected: z.number(),
    /** Child chats left alone because they were mid-turn. */
    childrenSkipped: z.array(z.string()),
  }),
});

/** Checks the chat's account's servers live, unless a check is under a minute old. */
export const checkChat = defineRpc({
  name: "mcp.check",
  input: agentRef.extend({ force: z.boolean().optional() }),
  output: z.object({ chat: chatMcp }),
});

export const ignoreServer = defineRpc({
  name: "mcp.ignore",
  input: z.object({ name: z.string().min(1), ignored: z.boolean() }),
  output: z.object({ ignored: z.array(z.string()) }),
});

/**
 * Starts signing the chat's account in to a server and returns the page to finish it on. Once the
 * browser comes back, the server is checked and the chat reconnects (after its turn, if busy).
 */
export const startSignIn = defineRpc({
  name: "mcp.sign-in",
  input: serverRef,
  output: z.object({ url: z.string() }),
});

export const cancelSignIn = defineRpc({
  name: "mcp.sign-in-cancel",
  input: serverRef,
  output: z.object({ ok: z.literal(true) }),
});
