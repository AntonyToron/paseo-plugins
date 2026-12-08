import { readFile, stat } from "node:fs/promises";
import type { ZeroSubState } from "../shared/accounts";
import { zeroSubStatePath } from "./paths";

let cached: { mtimeMs: number; state: ZeroSubState } | null = null;

/** ZeroSub's accounts and which agent runs on which, or null without ZeroSub. */
export async function zeroSubState(): Promise<ZeroSubState | null> {
  const path = zeroSubStatePath();
  let mtimeMs: number;
  try {
    ({ mtimeMs } = await stat(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (cached?.mtimeMs === mtimeMs) return cached.state;
  const state = JSON.parse(await readFile(path, "utf8")) as ZeroSubState;
  cached = { mtimeMs, state };
  return state;
}
