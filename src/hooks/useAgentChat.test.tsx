// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { cleanup, mount } from "../test-utils/mount";
import { useAgentChat } from "./useAgentChat";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function mountChat() {
  let current!: ReturnType<typeof useAgentChat>;
  function Harness() {
    const chat = useAgentChat();
    useLayoutEffect(() => { current = chat; }, [chat]);
    return null;
  }
  mount(<Harness />);
  return () => current;
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("passes Codex's reply to Claude when the user requests the next turn", async () => {
  vi.mocked(invoke).mockResolvedValueOnce("Codex response").mockResolvedValueOnce("Claude response");
  const chat = mountChat();
  act(() => chat().setDraft("Review this idea"));
  await act(async () => chat().send());
  expect(chat().agent).toBe("claude");
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => chat().send());
  expect(invoke).toHaveBeenLastCalledWith("run_agent_chat_turn", {
    agent: "claude",
    messages: [
      { speaker: "user", text: "Review this idea" },
      { speaker: "codex", text: "Codex response" },
    ],
  });
  expect(chat().messages.at(-1)).toEqual({ speaker: "claude", text: "Claude response" });
});

test("keeps a failed draft and sends it once on retry", async () => {
  vi.mocked(invoke).mockRejectedValueOnce("CLI unavailable").mockResolvedValueOnce("Response");
  const chat = mountChat();
  act(() => chat().setDraft("Review this idea"));
  await act(async () => chat().send());
  expect(chat().draft).toBe("Review this idea");
  expect(chat().messages).toEqual([]);
  expect(chat().error).toBe("CLI unavailable");
  await act(async () => chat().send());
  expect(chat().messages).toEqual([
    { speaker: "user", text: "Review this idea" },
    { speaker: "codex", text: "Response" },
  ]);
  expect(chat().error).toBeNull();
});
