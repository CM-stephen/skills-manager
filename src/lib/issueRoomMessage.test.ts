import { describe, expect, it } from "vitest";
import { formatAgentMessage } from "./issueRoomMessage";

describe("agent message formatting", () => {
  it("restores known missing spaces without changing URLs, Markdown links, paths or code", () => {
    const text = "Checked PR4064. Await653f CI. Re-inspected26final captures. FinalCI48333 is running. See \x60CI48333\x60 or [review](https://github.com/example/repo/pull/4064#discussion_r123). output/public-chat-4064-assessment-a.md";
    expect(formatAgentMessage(text)).toBe(
      "Checked PR 4064. Await 653f CI. Re-inspected 26 final captures. Final CI 48333 is running. See \x60CI48333\x60 or [review](https://github.com/example/repo/pull/4064#discussion_r123). output/public-chat-4064-assessment-a.md",
    );
  });

  it("keeps authored lists and breaks long unstructured updates into paragraphs", () => {
    const list = "Summary\n- First check passed.\n- Review pending.";
    expect(formatAgentMessage(list)).toBe(list);
    const sentence = "The integration check passed on the latest commit. ";
    expect(formatAgentMessage(sentence.repeat(6).trim()).split("\n\n")).toHaveLength(3);
  });
});

it("repairs the joined words in real PR updates without altering identifiers", () => {
  const source = [
    "Codex owns4109 newdev conflict: resolvedcashMode+credentialrevision imports, peercheckedmerge e5d07269e published,117Cash/Search/authtests pass; confirmingcurrentCIandcloseout.",
    "Claudeowns4064finalreviewreplies after4fccCI; its95tests,13failurecontrols and phone/desktopvisualchecks pass.4061greenawaitsmaintainer;4091wasmergedbymaintainer15:19.",
  ].join("\n\n");
  const formatted = [
    "Codex owns 4109 new dev conflict: resolved cashMode + credentialrevision imports, peer checked merge e5d07269e published, 117 Cash/Search/auth tests pass; confirming current CI and closeout.",
    "Claude owns 4064 final review replies after 4fcc CI; its 95 tests, 13 failure controls and phone/desktop visual checks pass. 4061 green awaits maintainer; 4091 was merged by maintainer 15:19.",
  ].join("\n\n");
  expect(formatAgentMessage(source)).toBe(formatted);
  expect(formatAgentMessage(formatted)).toBe(formatted);
});
