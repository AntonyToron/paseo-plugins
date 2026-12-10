import { describe, expect, it } from "vitest";
import { replyGist } from "../shared/last-said";

describe("replyGist", () => {
  it("takes the reply's first paragraph as plain text", () => {
    expect(
      replyGist(
        "**Green:** CI passed on [#9445](https://github.com/x/pull/9445).\n\nDetails follow.",
      ),
    ).toBe("Green: CI passed on #9445.");
    expect(replyGist("```bash\nls\n```\n\n- Fixed the race")).toBe("Fixed the race");
  });

  it("cuts a long opening at a word, and has nothing for a reply without words", () => {
    const gist = replyGist("word ".repeat(80));
    expect(gist?.endsWith("…")).toBe(true);
    expect(gist?.length).toBeLessThanOrEqual(161);
    expect(replyGist("   ")).toBeNull();
  });
});
