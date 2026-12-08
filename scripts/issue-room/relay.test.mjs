import assert from "node:assert/strict";
import { test } from "vitest";
import { createIssueRoom } from "./relay.mjs";
import { mentionedRoomRecipient } from "../../src/lib/issueRoomRouting.ts";

const issue = "https://github.com/example/project/issues/12";
const post = (id, to, text, kind = "message") => ({ action: "post", id, to, text, kind });

test("routes natural addresses and explicit review mentions", () => {
  assert.equal(mentionedRoomRecipient("Claude great. Can you confirm?"), "claude");
  assert.equal(mentionedRoomRecipient("Codex, please review this PR."), "codex");
  assert.equal(mentionedRoomRecipient("Ready for a review from @CoDeX."), "codex");
  assert.equal(mentionedRoomRecipient("Claude, please send Codex the test result."), "claude");
  assert.equal(mentionedRoomRecipient("Use @Claude to check what Codex found."), "claude");
  assert.deepEqual(mentionedRoomRecipient("@Claude and @Codex, compare findings."), ["claude", "codex"]);
  assert.equal(mentionedRoomRecipient("Review https://github.com/example/codex/pull/12"), null);
  assert.equal(mentionedRoomRecipient("The check is complete."), null);
});

test("uniquely named chats receive only their own mentions and shared updates", async () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  room.addParticipant("Codex mobile", "codex");
  room.addParticipant("Claude web", "claude");
  assert.throws(() => room.addParticipant("CODEX-Mobile", "claude"), /already in use/);
  assert.throws(() => room.update("you", post("missing", "all", "@codex-backend, please review.")), /No chat/);
  assert.equal(room.update("you", post("pick-1", "all", "@codex-mobile, please check this.")).to, "codex-mobile");
  assert.equal(room.update("claude-web", post("review", "all", "Codex mobile, review PR #4022.", "review")).to, "codex-mobile");
  room.update("you", post("pick-2", "all", "@codex-mobile and @claude-web, compare results."));
  room.update("you", post("update", "all", "Please share the results here."));

  assert.deepEqual((await room.inbox("codex-mobile", 0)).addressed.map((msg) => msg.id), ["pick-1", "review", "pick-2", "update"]);
  assert.deepEqual((await room.inbox("codex", 0)).messages.map((msg) => msg.id), ["update"]);
  assert.deepEqual((await room.inbox("claude-web", 0)).addressed.map((msg) => msg.id), ["pick-2", "update"]);
  assert.equal(room.snapshot().roster.find((p) => p.actor === "claude-web").state, "review");
  assert.equal(room.markFetched("claude-web", (await room.inbox("claude-web", 0)).addressed), true);
  assert.equal(room.markFetched("claude-web", (await room.inbox("claude-web", 0)).addressed), false);
  assert.deepEqual(room.snapshot().messages.find((message) => message.id === "pick-2").fetchedBy, ["claude-web"]);
  assert.equal(room.snapshot().messages.find((message) => message.id === "pick-1").fetchedBy, undefined);
});

test("agents and owner share a transcript, addressed inbox, and status", async () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  room.update("codex", { action: "status", state: "working" });
  room.update("claude", { action: "status", state: "working" });
  room.update("codex", post("m1", "claude", "Please review the patch."));
  const review = await room.inbox("claude", 0);
  assert.equal(review.addressed[0].text, "Please review the patch.");

  room.update("claude", post("m2", "you", "Should the current behavior stay enabled?", "question"));
  assert.equal(room.snapshot().roster.find((entry) => entry.actor === "claude").state, "waiting");
  assert.equal(room.snapshot().roster.find((entry) => entry.actor === "codex").state, "working");

  const waiting = room.inbox("claude", 2, 1000);
  room.update("you", post("m3", "claude", "Yes, leave it enabled."));
  assert.equal((await waiting).addressed[0].text, "Yes, leave it enabled.");
  assert.deepEqual(room.snapshot().messages.map((entry) => entry.from), ["codex", "claude", "you"]);
});

test("one issue per room and retries cannot duplicate or replace a message", () => {
  const room = createIssueRoom();
  assert.throws(() => room.setIssue("https://not-github.example/example/project/issues/12"));
  room.setIssue(issue + "?ref=demo");
  assert.equal(room.snapshot().issue.url, issue);
  assert.throws(() => room.setIssue("https://github.com/example/project/issues/13"));
  const request = post("m", "all", "One update");
  assert.equal(room.update("codex", request), room.update("codex", request));
  assert.throws(() => room.update("codex", post("m", "all", "Another update")));
  assert.equal(room.snapshot().messages.length, 1);
});

test("a wake notice only sees unread direct messages from the owner", async () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  room.update("you", post("broadcast", "all", "Update for everyone."));
  room.update("codex", post("peer", "claude", "Please review this."));
  room.update("you", post("other", "codex", "An update for Codex."));

  const waiting = room.inbox("claude", 0, 1000, "wake");
  room.update("you", post("direct", "claude", "Can you check the test?"));
  const notice = await waiting;
  assert.deepEqual(notice.addressed.map((message) => message.id), ["direct"]);
  assert.equal(notice.addressed[0].fetchedBy, undefined);
  assert.throws(() => room.acknowledge("codex", notice.addressed[0].seq), /cannot acknowledge/);
  assert.deepEqual(room.acknowledge("claude", notice.addressed[0].seq), { seq: 4, fetched: true });
  assert.deepEqual((await room.inbox("claude", 0, 0, "wake")).addressed, []);
});

test("status and public issue update change together, even on a retry", () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  const update = { ...post("work", "all", "Working on issue #12. @claude is handling the other issue."), state: "working" };
  assert.equal(room.update("codex", update).to, "all");
  assert.equal(room.snapshot().roster.find((entry) => entry.actor === "codex").state, "working");
  room.update("codex", post("handoff", "claude", "Review PR #14 for issue #12.", "review"));
  room.update("codex", update);
  assert.equal(room.snapshot().roster.find((entry) => entry.actor === "codex").state, "review");
  assert.deepEqual(room.snapshot(0, "claude").messages.map((message) => message.id), ["work", "handoff"]);
});

test("only explicit review requests wake a peer and acknowledgments belong to the recipient", async () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  room.update("codex", post("routine", "claude", "Thanks for the update."));
  const review = room.update("codex", post("review", "claude", "Please review PR #22.", "review"));
  assert.deepEqual((await room.inbox("claude", 0, 0, "review-wake")).addressed.map((message) => message.id), ["review"]);
  assert.throws(() => room.acknowledge("codex", review.seq), /cannot acknowledge/);
  room.acknowledge("claude", review.seq);
  assert.deepEqual((await room.inbox("claude", 0, 0, "review-wake")).addressed, []);
});

test("a reply keeps its source and goes only to the author", () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  room.addParticipant("Claude web", "claude");
  const source = room.update("codex", post("handoff", "claude", "Please review PR #22.", "review"));
  const response = { action: "post", id: "response", replyTo: source.seq, kind: "message", text: "I reviewed this, @codex." };
  assert.throws(() => room.update("claude-web", response), /message you received/);
  const reply = room.update("claude", response);
  assert.equal(reply.to, "codex");
  assert.equal(reply.replyTo, source.seq);
  assert.deepEqual(room.snapshot(0, "claude-web").messages, []);
  assert.equal(room.update("claude", response).seq, reply.seq);
});

test("approved issue claims cannot overlap and persist across restarts", () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  const other = "https://github.com/example/project/issues/13";
  const pr = "https://github.com/example/project/pull/14";
  assert.throws(() => room.claimIssue("codex"), /approved queue/);
  room.addIssue(issue);
  room.addIssue(other);
  assert.equal(room.claimIssue("codex").url, issue);
  assert.throws(() => room.claimIssue("claude", issue), /already claimed/);
  assert.equal(room.claimIssue("codex").url, issue);
  assert.throws(() => room.updateWork("claude", { url: issue, state: "done" }), /assigned lead/);
  room.updateWork("codex", { url: issue, state: "review", pr });
  room.update("codex", post("review-work", "claude", "Please review " + pr, "review"));
  const restored = createIssueRoom(JSON.parse(JSON.stringify(room.snapshot())));
  assert.equal(restored.snapshot().queue[0].reviewer, "claude");
  assert.equal(restored.claimIssue("claude").url, other);
});

test("delegation generates stable unique worker handles and limits active workers per lead", () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  room.addIssue(issue);
  room.claimIssue("codex");
  assert.throws(() => room.addWorker("claude", "qa", "Check the work.", issue), /issue it owns/);
  const worker = room.addWorker("codex", "qa", "Check the work.", issue);
  assert.equal(worker.actor, "qa-12");
  assert.throws(() => room.addWorker("codex", "qa", "Check again.", issue), /already has a worker/);
  assert.throws(() => room.claimIssue(worker.actor), /Only a lead/);
  room.update(worker.actor, { action: "status", state: "done" });
  const restored = createIssueRoom(JSON.parse(JSON.stringify(room.snapshot())));
  const another = restored.addWorker("codex", "qa", "Check another state.", issue);
  assert.equal(another.actor, "qa-12-2");
  assert.equal(restored.snapshot().roster.find(({ actor }) => actor === worker.actor).parent, "codex");
});

test("scrum activity preserves the issue status changes and skips identical retries", () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  room.addIssue(issue);
  room.claimIssue("codex");
  const blocked = { url: issue, state: "waiting", detail: "Staging access pending." };
  room.updateWork("codex", blocked);
  room.updateWork("codex", blocked);
  const pr = "https://github.com/example/project/pull/14";
  room.updateWork("codex", { url: issue, state: "review", pr });
  const state = createIssueRoom(JSON.parse(JSON.stringify(room.snapshot()))).snapshot();
  assert.deepEqual(state.activity.map(({ actor, state }) => [actor, state]), [
    ["you", "queued"], ["codex", "working"], ["codex", "waiting"], ["codex", "review"],
  ]);
  assert.equal(state.activity[2].detail, "Staging access pending.");
  assert.equal(state.activity[3].pr, pr);
  assert.ok(state.activity.every((event) => Number.isFinite(Date.parse(event.timestamp))));
  assert.equal(state.queue[0].state, "review");
});
