import { describe, expect, it } from "vitest";
import { providerUserText } from "./provider-user-text.mjs";

describe("provider user turns", () => {
  it("preserves the owner's text and strips an opening routing mention only", () => {
    const message = { from: "you", seq: 18, issueUrl: "https://github.com/example/repo/issues/1",
      text: "@claude,  Start here.\n\nKeep @codex informed." };
    expect(providerUserText(message, "claude")).toBe("Start here.\n\nKeep @codex informed.");
    expect(providerUserText({ ...message, text: "Keep @claude informed." }, "claude")).toBe("Keep @claude informed.");
    expect(providerUserText({ ...message, text: "First line.\n  second line" }, "codex")).toBe("First line.\n  second line");
    expect(providerUserText({ ...message, to: ["claude", "codex"], text: "@claude @codex Check this." }, "codex")).toBe("Check this.");
    expect(providerUserText({ ...message, text: "@claude" }, "claude")).toBe("@claude");
  });

  it("preserves the sender and ticket on peer handoffs", () => {
    const message = { from: "codex", seq: 24, issueUrl: "https://github.com/example/repo/issues/1", text: "Review this change." };
    expect(providerUserText(message, "claude")).toBe(
      "Agent handoff from @codex in Skills Manager (message #24).\nTicket: https://github.com/example/repo/issues/1\n\nReview this change.",
    );
  });
});
