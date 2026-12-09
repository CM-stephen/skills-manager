import { describe, expect, it } from "vitest";
import { createIssueRoom } from "./relay.mjs";
import { manageAgentSessions } from "./managed-agents.mjs";

const issue = "https://github.com/example/repo/issues/7";
const binding = { provider: "claude", id: "4474b466-9c9e-4d12-92cd-b4a2321a4843", cwd: process.cwd(), after: 0 };

function start(saved, runClaudeTurn) {
  const room = createIssueRoom(saved?.room);
  if (!saved) room.setIssue(issue);
  const bindings = new Map(saved?.bindings ?? [["claude", structuredClone(binding)]]);
  let checkpoint;
  const save = () => { checkpoint = structuredClone({ room: room.snapshot(), bindings: [...bindings] }); };
  const managed = manageAgentSessions({
    room, bindings, save, rules: [], cli: () => "", tokens: new Map(), runClaudeTurn,
  });
  return { room, bindings, managed, checkpoint: () => checkpoint };
}

function send(room, id, text) {
  return room.update("you", { action: "post", kind: "message", to: "claude", id, text });
}

describe("managed Claude session delivery", () => {
  it("dispatches to the original session on demand and restores the same session after restart", async () => {
    const received = [];
    const reply = async ({ binding, prompt, started }) => {
      received.push({ id: binding.id, prompt });
      started();
      return "Response " + received.length;
    };
    const before = start(undefined, reply);
    send(before.room, "one", "First test message");
    before.managed.kick();
    await expect.poll(() => before.room.snapshot().messages.at(-1)?.text).toBe("Response 1");
    before.managed.stop();

    const after = start(before.checkpoint(), reply);
    send(after.room, "two", "Second test message");
    after.managed.kick();
    await expect.poll(() => after.room.snapshot().messages.at(-1)?.text).toBe("Response 2");
    expect(received.map(({ id }) => id)).toEqual([binding.id, binding.id]);
    expect(received[1].prompt).toContain("Second test message");
    expect(after.room.snapshot().messages.filter(({ from }) => from === "claude").map(({ replyTo }) => replyTo)).toEqual([1, 3]);
    after.managed.stop();
  });

  it("preserves a failed message and retries explicitly without spilling to another chat", async () => {
    let attempt = 0;
    const room = start(undefined, async ({ started }) => {
      started();
      if (++attempt === 1) throw new Error("OAuth session expired");
      return "Recovered";
    });
    send(room.room, "blocked", "Retry test");
    room.managed.kick();
    await expect.poll(() => room.bindings.get("claude").failure).toContain("sign-in expired");
    expect(room.room.snapshot().messages.map(({ from }) => from)).toEqual(["you"]);
    room.managed.retry("claude");
    await expect.poll(() => room.room.snapshot().messages.at(-1)?.text).toBe("Recovered");
    expect(room.room.snapshot().messages.at(-1).replyTo).toBe(1);
    room.managed.stop();
  });
});
