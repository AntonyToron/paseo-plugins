const MAX_LENGTH = 160;

/**
 * The opening of a reply as plain text, cut at a word: enough to recall where a chat left off.
 * Null for a reply with no words, such as one that only calls tools.
 */
export function replyGist(reply: string): string | null {
  const paragraph = reply
    .split(/\n\s*\n/)
    .map((part) =>
      part
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/^\s*(?:#+|[-*>]|\d+\.)\s+/gm, "")
        .replace(/[*_`]/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .find(Boolean);
  if (!paragraph) return null;
  if (paragraph.length <= MAX_LENGTH) return paragraph;
  const cut = paragraph.slice(0, MAX_LENGTH);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), MAX_LENGTH - 20))}…`;
}
