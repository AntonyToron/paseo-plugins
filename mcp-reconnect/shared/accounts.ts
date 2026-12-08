export type Family = "claude" | "codex";

/** The parts of ZeroSub's state (PASEO_HOME/zerosub/state.json) this plugin reads. */
export interface ZeroSubState {
  accounts?: {
    id: string;
    family: string;
    label?: string;
    email?: string | null;
    kind?: string;
    /** The account's CLAUDE_CONFIG_DIR or CODEX_HOME; null for the CLI's own login. */
    home?: string | null;
  }[];
  defaults?: Partial<Record<string, string | null>>;
  /** The account each agent was put on. */
  bindings?: Record<string, { accountId?: string }>;
  /** The account each open agent's process runs on right now. */
  sessions?: Record<string, { accountId?: string; family?: string }>;
}

export interface Account {
  /** Null without ZeroSub: the CLI's own login, as the daemon starts it. */
  id: string | null;
  label: string;
  email: string | null;
  home: string | null;
}

export const DEFAULT_ACCOUNT: Account = {
  id: null,
  label: "Default account",
  email: null,
  home: null,
};

/** The account an agent runs on: its live process's, else the one it was put on, else the default. */
export function accountFor(state: ZeroSubState | null, agentId: string, family: Family): Account {
  if (!state?.accounts?.length) return DEFAULT_ACCOUNT;
  const session = state.sessions?.[agentId];
  const id =
    (session?.family === family ? session.accountId : undefined) ??
    state.bindings?.[agentId]?.accountId ??
    state.defaults?.[family] ??
    undefined;
  const accounts = state.accounts.filter((account) => account.family === family);
  const account =
    accounts.find((candidate) => candidate.id === id) ??
    accounts.find((candidate) => candidate.kind === "main");
  if (!account) return DEFAULT_ACCOUNT;
  return {
    id: account.id,
    label: account.label ?? account.id,
    email: account.email ?? null,
    home: account.home ?? null,
  };
}

const BLANKED_AUTH: Record<Family, readonly string[]> = {
  claude: ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"],
  codex: ["CODEX_ACCESS_TOKEN"],
};

/**
 * The environment a CLI runs with on this account, the way ZeroSub starts that account's agents:
 * its home as the config directory, with tokens that would override the home's login blanked.
 */
export function accountEnv(
  account: Account,
  family: Family,
  base: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env = { ...base };
  if (account.id === null) return env;
  const homeKeys =
    family === "claude" ? ["CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR"] : ["CODEX_HOME"];
  for (const key of homeKeys) {
    if (account.home) env[key] = account.home;
    else delete env[key];
  }
  if (account.home) for (const key of BLANKED_AUTH[family]) if (env[key]) env[key] = "";
  return env;
}

/** Live checks and sign-ins are per account, and Claude's per folder too. */
export const accountKey = (family: Family, account: Account) =>
  `${family}:${account.id ?? "default"}`;
