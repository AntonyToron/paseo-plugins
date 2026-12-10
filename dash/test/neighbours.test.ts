import { describe, expect, it } from "vitest";
import { neighboursPrompt } from "../shared/neighbours";

const now = Date.parse("2026-12-10T12:00:00.000Z");

describe("neighboursPrompt", () => {
  it("lists the chats beside this one, most recently active first, with how to ask them", () => {
    const prompt = neighboursPrompt(
      [
        { id: "a1", title: "Old work", status: "closed", activeAt: "2026-12-07T12:00:00.000Z" },
        {
          id: "a2",
          title: "Start upgrade speed",
          status: "idle",
          activeAt: "2026-12-10T11:30:00.000Z",
        },
      ],
      now,
    );
    expect(prompt).toContain('paseo send <id> "<question>"');
    expect(prompt?.indexOf("Start upgrade speed")).toBeLessThan(prompt?.indexOf("Old work") ?? 0);
    expect(prompt).toContain("- Start upgrade speed (`a2`, idle, active 30m ago)");
  });

  it("says nothing for a chat alone in its workspace, and caps a long list", () => {
    expect(neighboursPrompt([], now)).toBeNull();
    const many = Array.from({ length: 15 }, (_, i) => ({
      id: `a${i}`,
      title: `Chat ${i}`,
      status: "closed",
      activeAt: null,
    }));
    expect(neighboursPrompt(many, now)).toContain("3 older chats aren't listed");
  });
});
