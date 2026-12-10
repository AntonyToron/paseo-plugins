export interface Neighbour {
  id: string;
  title: string;
  status: string;
  activeAt: string | null;
}

const MAX_LISTED = 12;

function ago(iso: string | null, now: number): string {
  if (!iso) return "";
  const minutes = Math.round((now - Date.parse(iso)) / 60_000);
  if (minutes < 60) return `${Math.max(minutes, 0)}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

/**
 * Told to a chat as it opens, so it can ask the chats beside it in the same workspace instead of
 * working out again what one of them already knows. Null when it has no neighbours.
 */
export function neighboursPrompt(
  neighbours: readonly Neighbour[],
  now = Date.now(),
): string | null {
  const listed = [...neighbours]
    .sort((a, b) => (b.activeAt ?? "").localeCompare(a.activeAt ?? ""))
    .slice(0, MAX_LISTED);
  if (!listed.length) return null;
  const lines = listed.map((chat) => {
    const when = ago(chat.activeAt, now);
    return `- ${chat.title} (\`${chat.id}\`, ${chat.status}${when ? `, active ${when}` : ""})`;
  });
  const more =
    neighbours.length > listed.length
      ? `\n\n${neighbours.length - listed.length} older chats aren't listed; \`paseo ls --json\` shows them all.`
      : "";
  return `## Other chats in this workspace

These chats share this workspace with you, most recently active first. When one of them likely knows something you need, because it built what you're touching or looked into the same problem, ask it rather than working it out again: \`paseo send <id> "<question>"\` waits for its answer, and \`paseo agent logs <id>\` shows what it has done.

${lines.join("\n")}${more}`;
}
