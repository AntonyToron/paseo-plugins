import { describe, expect, it } from "vitest";
import { ArtifactScanner, QUICK_ACTIONS } from "../shared/actions";

const line = (timestamp: string, content: unknown[]) =>
  JSON.stringify({ timestamp, message: { content } });

describe("ArtifactScanner", () => {
  it("collects published pages with their titles and links, newest first", () => {
    const scanner = new ArtifactScanner();
    scanner.read(
      line("2026-12-07T16:19:00Z", [
        {
          type: "tool_use",
          id: "t1",
          name: "mcp__claude-artifacts__publish_files",
          input: { title: "PR 9335 review" },
        },
      ]),
    );
    scanner.read(
      line("2026-12-07T16:19:55Z", [
        {
          type: "tool_result",
          tool_use_id: "t1",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                title: "PR 9335 review",
                url: "https://claude.ai/artifact/7h9fYhhQ",
              }),
            },
          ],
        },
      ]),
    );
    scanner.read(
      line("2026-12-08T10:00:00Z", [
        {
          type: "tool_use",
          id: "t2",
          name: "Artifact",
          input: { file_path: "/tmp/growth-plan.html" },
        },
      ]),
    );
    scanner.read(
      line("2026-12-08T10:00:05Z", [
        {
          type: "tool_result",
          tool_use_id: "t2",
          content:
            "Created a new Artifact at https://claude.ai/artifact/CM9CEK (version 1) from the Artifact type https://claude.ai/artifact/8jTsAF",
        },
      ]),
    );
    expect(scanner.newestFirst()).toEqual([
      {
        url: "https://claude.ai/artifact/CM9CEK",
        title: "growth-plan.html",
        at: "2026-12-08T10:00:05Z",
      },
      {
        url: "https://claude.ai/artifact/7h9fYhhQ",
        title: "PR 9335 review",
        at: "2026-12-07T16:19:55Z",
      },
    ]);
  });

  it("ignores reads and lists, which aren't publishes", () => {
    const scanner = new ArtifactScanner();
    scanner.read(
      line("t", [
        {
          type: "tool_use",
          id: "r",
          name: "Artifact",
          input: { action: "read", url: "https://claude.ai/artifact/x" },
        },
      ]),
    );
    scanner.read(
      line("t", [
        { type: "tool_result", tool_use_id: "r", content: "https://claude.ai/artifact/x" },
      ]),
    );
    expect(scanner.newestFirst()).toEqual([]);
  });
});

describe("QUICK_ACTIONS", () => {
  it("names the chat's PR in the PR actions", () => {
    const merge = QUICK_ACTIONS.find((action) => action.id === "merge-dev");
    expect(merge?.text({ number: 9445 })).toContain("PR #9445");
  });
});
