import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function paseoHome(): string {
  const raw = process.env.PASEO_HOME ?? "~/.paseo";
  if (raw === "~") return homedir();
  return resolve(raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw);
}

export const pluginDataDir = () => join(paseoHome(), "plugin-data", "mcp-reconnect");
export const zeroSubStatePath = () => join(paseoHome(), "zerosub", "state.json");

/** Every ZeroSub Claude home links `projects` back here, so transcripts are found the same way. */
export const claudeHome = () => process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
export const codexHome = () => process.env.CODEX_HOME ?? join(homedir(), ".codex");
