import assert from "node:assert/strict";
import { test } from "vitest";
import { createIssueRoom } from "./relay.mjs";
import { mentionedRoomRecipient } from "../../src/lib/issueRoomRouting.ts";

const issue = "https://github.com/example/project/issues/12";
const post = (id, to, text, kind = "message") => ({ action: "post", id, to, text, kind });

test("owner-assigned ticket chats can run concurrently without a queue announcement", () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  const first = "https://github.com/example/project/issues/13";
  const second = "https://github.com/example/project/issues/14";
  room.addIssue(first, { announce: false });
  room.claimIssue("codex", first, true, true);
  room.addIssue(second, { announce: false });
  room.claimIssue("codex", second, true, true);
  room.updateWork("codex", { url: first, state: "waiting", detail: "Waiting for an API contract." });
  assert.deepEqual(room.snapshot().queue.map(({ owner, state }) => [owner, state]), [["codex", "waiting"], ["codex", "working"]]);
  assert.equal(room.snapshot().messages.length, 0);
  assert.ok(room.snapshot().activity.every(({ state }) => state !== "queued"));
});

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

test("an owner broadcast wakes both agents without waking peers for routine agent updates", async () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  room.update("you", post("broadcast", "all", "Update for everyone."));
  room.update("codex", post("peer", "claude", "Please review this."));
  room.update("you", post("other", "codex", "An update for Codex."));

  assert.deepEqual((await room.inbox("codex", 0, 0, "wake")).addressed.map((message) => message.id), ["broadcast", "other"]);
  assert.deepEqual((await room.inbox("claude", 0, 0, "wake")).addressed.map((message) => message.id), ["broadcast"]);
  room.acknowledge("claude", 1);
  const waiting = room.inbox("claude", 0, 1000, "wake");
  room.update("you", post("direct", "claude", "Can you check the test?"));
  const notice = await waiting;
  assert.deepEqual(notice.addressed.map((message) => message.id), ["direct"]);
  assert.equal(notice.addressed[0].fetchedBy, undefined);
  assert.throws(() => room.acknowledge("codex", notice.addressed[0].seq), /cannot acknowledge/);
  assert.deepEqual(room.acknowledge("claude", notice.addressed[0].seq), { seq: 4, fetched: true });
  assert.deepEqual((await room.inbox("claude", 0, 0, "wake")).addressed, []);
});

test("the Codex receiver returns a threaded answer once and preserves a manual reply", () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  const first = room.update("you", post("status-for-both", "all", "Where are we at?"));
  assert.throws(() => room.mirrorReply("claude", first.seq, "Status."), /receiving Codex chat/);
  const answer = room.mirrorReply("codex", first.seq, "Checking CI.");
  assert.deepEqual([answer.from, answer.to, answer.replyTo, answer.text], ["codex", "you", first.seq, "Checking CI."]);
  assert.equal(room.mirrorReply("codex", first.seq, "Checking CI.").seq, answer.seq);
  const second = room.update("you", post("follow-up", "codex", "Any blocker?"));
  const manual = room.update("codex", { action: "post", id: "manual-answer", kind: "message", replyTo: second.seq, text: "Runtime outage." });
  assert.equal(room.mirrorReply("codex", second.seq, "Blocked.").seq, manual.seq);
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

test("a handoff wakes one reviewer and ignores duplicate handoffs and stale verdicts", async () => {
  const room = createIssueRoom();
  const pr = "https://github.com/example/project/pull/14";
  room.setIssue(issue);
  room.addIssue(issue);
  room.claimIssue("codex", issue);
  const queueCursor = room.snapshot().cursor;
  const first = { url: issue, pr, commit: "a".repeat(40), detail: "npm test passed." };
  room.handoffWork("codex", first, "claude");
  room.handoffWork("codex", first, "claude");
  const inbox = await room.inbox("claude", queueCursor, 0, "review-wake");
  assert.deepEqual(inbox.addressed.map(({ to, kind, text }) => [to, kind, text.includes(first.commit)]), [["claude", "review", true]]);
  assert.throws(() => room.recordVerdict("codex", { ...first, verdict: "approved" }), /assigned reviewer/);
  const revision = { ...first, commit: "b".repeat(40) };
  room.handoffWork("codex", revision, "claude");
  assert.throws(() => room.recordVerdict("claude", { ...first, verdict: "approved" }), /current commit/);
  room.recordVerdict("claude", { ...revision, verdict: "changes", detail: "Fix the failing case." });
  const restored = createIssueRoom(JSON.parse(JSON.stringify(room.snapshot())));
  assert.match(restored.snapshot().queue[0].detail, /Changes requested/);
  assert.match((await restored.inbox("codex", queueCursor, 0, "review-wake")).addressed[0].text, /Fix the failing case/);
  const final = { ...first, commit: "c".repeat(40) };
  restored.handoffWork("codex", final, "claude");
  restored.recordVerdict("claude", { ...final, verdict: "approved", detail: "No findings." });
  assert.equal(restored.snapshot().queue[0].state, "review");
  assert.match(restored.snapshot().queue[0].detail, /Approved in room.*checks and merge/);
});

test("a lead can release stopped work to another agent without allowing duplicate claims", async () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  room.addIssue(issue);
  room.claimIssue("codex", issue);
  assert.throws(() => room.yieldWork("claude", { url: issue, detail: "Runtime unavailable." }, "codex"), /assigned lead/);
  const queueCursor = room.snapshot().cursor;
  room.yieldWork("codex", { url: issue, detail: "Runtime unavailable. No code changes." }, "claude");
  assert.equal(room.snapshot().queue[0].state, "queued");
  assert.match((await room.inbox("claude", queueCursor, 0, "review-wake")).addressed[0].text, /No code changes/);
  room.claimIssue("claude", issue);
  assert.throws(() => room.updateWork("codex", { url: issue, state: "working" }), /assigned lead/);
});

test("queueing wakes both lead chats and lets each reply to one queue notice", async () => {
  const room = createIssueRoom();
  const other = "https://github.com/example/project/issues/13";
  room.setIssue(issue);
  room.addIssue(issue);
  room.claimIssue("codex", issue);
  const worker = room.addWorker("codex", "qa", "Verify the change.", issue);
  const cursor = room.snapshot().cursor;
  const codexWake = room.inbox("codex", cursor, 500, "review-wake");
  const claudeWake = room.inbox("claude", cursor, 500, "review-wake");

  room.addIssue(other);
  room.addIssue(other + "?ref=retry");
  const [{ addressed: codexInbox }, { addressed: claudeInbox }] = await Promise.all([codexWake, claudeWake]);
  assert.equal(codexInbox.length, 1);
  const [notice] = codexInbox;
  assert.match(notice.text, /https:\/\/github\.com\/example\/project\/issues\/13/);
  assert.deepEqual(claudeInbox, [notice]);
  assert.deepEqual((await room.inbox(worker.actor, cursor, 0, "review-wake")).addressed, []);
  assert.equal(room.snapshot().queue.find(({ url }) => url === other).state, "queued");

  for (const actor of ["codex", "claude"]) {
    room.acknowledge(actor, notice.seq);
    room.update(actor, { ...post("reply-" + actor, "you", "Saw the queued issue."), replyTo: notice.seq });
    assert.deepEqual((await room.inbox(actor, cursor, 0, "review-wake")).addressed, []);
  }
  assert.deepEqual(notice.fetchedBy, ["codex", "claude"]);
  assert.deepEqual(room.snapshot(cursor).messages.filter(({ replyTo }) => replyTo === notice.seq).map(({ from }) => from), ["codex", "claude"]);
});

test("steering reaches only Codex, skips ordinary queued messages, and records the delivery mode", async () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  const queued = room.update("you", post("queued", "codex", "Wait until the next turn."));
  const steer = room.update("you", { ...post("steer", "codex", "Adjust the current task."), delivery: "steer" });
  assert.throws(() => room.update("you", { ...post("unsupported", "claude", "Steer this."), delivery: "steer" }), /only for/);
  assert.deepEqual((await room.inbox("codex", 0, 0, "steer")).addressed.map(({ seq }) => seq), [steer.seq]);
  room.acknowledge("codex", steer.seq, true);
  assert.equal(room.snapshot().messages.find(({ seq }) => seq === steer.seq).steered, true);
  assert.deepEqual((await room.inbox("codex", 0, 0, "review-wake")).addressed.map(({ seq }) => seq), [queued.seq]);
});

test("persists ticket messages and links receiver replies to the same ticket", () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  room.addIssue(issue);
  const first = room.update("you", { ...post("ticket-message", "codex", "How is it going?"), issueUrl: issue });
  const reply = room.mirrorReply("codex", first.seq, "Working on it.");
  assert.equal(reply.issueUrl, issue);
  const restored = createIssueRoom(structuredClone(room.snapshot()));
  assert.deepEqual(restored.snapshot().messages.filter(({ id }) => id === first.id || id === reply.id).map(({ issueUrl }) => issueUrl), [issue, issue]);
  assert.throws(() => room.update("you", { ...post("invalid-ticket", "codex", "Other"), issueUrl: "https://github.com/other/repo/issues/1" }), /ticket in this room/);
});

test("removing an unused duplicate preserves the original chat, work and history", () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  room.addIssue(issue);
  room.claimIssue("claude", issue);
  room.addParticipant("Cade Claude", "claude");
  room.removeUnusedParticipant("cade-claude");
  const state = room.snapshot();
  assert.equal(state.roster.filter(({ provider }) => provider === "claude").length, 1);
  assert.equal(state.queue[0].owner, "claude");
  assert.ok(state.messages.length);
  assert.throws(() => room.removeUnusedParticipant("claude"), /room history|work/);
});

test("a blocked audit can be reassigned and return with evidence for the same revision", () => {
  const room = createIssueRoom();
  const commit = "a".repeat(40);
  room.setIssue(issue);
  room.addIssue(issue);
  room.claimIssue("codex", issue, true);
  room.submitAudit("codex", { url: issue, commit, detail: "Author checks." });
  room.startAudit(issue, "claude");
  room.finishAudit(issue, commit, "blocked", "claude", "Need exact check output.");
  const before = room.snapshot().cursor;
  room.assignAuditFix(issue, "codex", "fix-audit", true);
  assert.equal(room.snapshot().cursor, before);
  assert.equal(room.snapshot().queue[0].audit.status, "fixing");
  room.submitAudit("codex", { url: issue, commit, detail: "Exact checks passed." });
  assert.equal(room.snapshot().queue[0].audit.status, "ready");
  room.startAudit(issue, "claude");
  room.finishAudit(issue, commit, "passed", "claude");
  assert.equal(room.snapshot().queue[0].audit.status, "passed");
});

test("pre-PR audit gates publication and hands changes back for a fresh revision", () => {
  const room = createIssueRoom();
  room.setIssue(issue);
  room.addIssue(issue);
  room.claimIssue("claude", issue, true);
  const first = "a".repeat(40);
  const second = "b".repeat(40);
  assert.throws(() => room.updateWork("claude", { url: issue, state: "review", pr: "https://github.com/example/project/pull/13" }), /pass peer audit/);
  room.submitAudit("claude", { url: issue, commit: first, detail: "Self-audit passed." });
  assert.equal(room.snapshot().queue[0].state, "review");
  assert.throws(() => room.startAudit(issue, "claude"), /different agent/);
  room.startAudit(issue, "codex");
  room.finishAudit(issue, first, "changes", "codex", "Handle the empty state.");
  assert.equal(room.snapshot().queue[0].audit.status, "changes");
  room.assignAuditFix(issue, "claude", "assign-fixes");
  assert.match(room.snapshot().messages.at(-1).text, /Handle the empty state/);
  assert.equal(room.snapshot().queue[0].state, "working");
  room.submitAudit("claude", { url: issue, commit: second, detail: "Fixed empty state. Checks pass." });
  room.startAudit(issue, "codex");
  room.finishAudit(issue, first, "passed", "codex");
  assert.equal(room.snapshot().queue[0].audit.status, "running");
  room.finishAudit(issue, second, "passed", "codex");
  assert.equal(room.snapshot().queue[0].audit.status, "passed");
  assert.equal(room.snapshot().queue[0].pr, undefined);
  const pr = "https://github.com/example/project/pull/13";
  assert.throws(() => room.updateWork("claude", { url: issue, state: "review", pr }, first), /exact PR head/);
  assert.equal(room.reconcilePullRequest(issue, { url: pr, state: "OPEN", headRefOid: first }), false);
  assert.equal(room.reconcilePullRequest(issue, { url: pr, state: "OPEN", headRefOid: second }), true);
  assert.equal(room.snapshot().queue[0].pr, pr);
});
