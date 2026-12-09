import assert from "node:assert/strict";
import { test } from "vitest";
import { canRetrySavedReview, peerFixOutcome, pullReviewStatus, reviewBlocker, reviewVerdict, ticketRunNotice } from "./review-status.mjs";

const ticket = { pr: "https://github.com/example/project/pull/1", state: "review", review: { commit: "one" } };
const closed = { status: "done", closed: true, revision: "one" };

test("restores historical verdicts without treating a closed chat as a pass", () => {
  assert.equal(reviewVerdict("**Verdict: Changes required before merge.**\n\n- **CI blocker.** The test timed out."), "blocked");
  assert.equal(reviewVerdict("**Verdict: Changes requested** for the PR."), "changes");
  assert.equal(reviewVerdict("REVIEW: PASS\nVerified checks."), "approved");
  assert.equal(pullReviewStatus(ticket, closed, { head: "one" }), "unverified");
  assert.equal(pullReviewStatus(ticket, { ...closed, verdict: "changes" }, { head: "one" }), "changes");
  assert.equal(pullReviewStatus(ticket, { ...closed, verdict: "approved" }, { head: "one", checks: "FAILURE" }), "ci");
});

test("a new PR head invalidates the previous verdict", () => {
  assert.equal(pullReviewStatus(ticket, { ...closed, verdict: "changes" }, { head: "two" }), "outdated");
  assert.equal(pullReviewStatus({ ...ticket, state: "done" }, closed, { head: "one", checks: "FAILURE" }), undefined);
  assert.equal(pullReviewStatus(ticket, { ...closed, verdict: "blocked" }, { head: "one" }), "blocked");
});

test("a successful rerun clears a CI-only block on the same revision", () => {
  assert.equal(pullReviewStatus(ticket, { ...closed, verdict: "blocked", findings: "- **CI blocker.** Timed out." },
    { head: "one", checks: "SUCCESS" }), "recheck");
});

test("every non-passing peer verdict leaves a visible review status for assignment", () => {
  assert.deepEqual(peerFixOutcome("changes"), { status: "changes_requested" });
  assert.deepEqual(peerFixOutcome("blocked"), { status: "review_blocked" });
  assert.deepEqual(peerFixOutcome(undefined), { status: "review_blocked" });
  assert.deepEqual(peerFixOutcome("approved"), { status: "approved" });
});

test("a stopped review retries the saved commit instead of restarting development", () => {
  const saved = { status: "failed", commit: "local-fix" };
  const blocked = { status: "failed", revision: "local-fix", verdict: "blocked" };
  assert.equal(canRetrySavedReview(saved, blocked), true);
  assert.equal(canRetrySavedReview(saved, { ...blocked, revision: "old" }), false);
  assert.equal(canRetrySavedReview(saved, { ...blocked, verdict: "changes" }), false);
  assert.equal(canRetrySavedReview({ ...saved, status: "review_blocked" }), true);
  assert.equal(canRetrySavedReview({ status: "failed" }, blocked), false);
});

test("ticket run notices preserve the provider reset time and distinguish silence from timeouts", () => {
  const error = "Claude stopped: You've hit your session limit · resets 2:20pm (America/New_York)";
  assert.deepEqual(ticketRunNotice({ error }), { label: "Usage capped", detail: error });
  assert.equal(ticketRunNotice({ running: true, lastActivityAt: 5000, now: 124999 }), undefined);
  assert.equal(ticketRunNotice({ running: true, lastActivityAt: 5000, now: 125000 }).label, "No recent activity");
  assert.equal(ticketRunNotice({ running: false, lastActivityAt: 5000, now: 125000 }), undefined);
  assert.equal(ticketRunNotice({ error: "The Codex worker timed out." }).label, "Timed out");
});

test("the ticket shows the actual review blocker rather than the verdict or passing checks", () => {
  const report = "REVIEW: BLOCKED\n\nFrontend checks passed.\n\nI could not load the repository review skills.";
  assert.equal(reviewBlocker(report), "I could not load the repository review skills.");
  assert.equal(reviewBlocker("FIX: BLOCKED\n\nFILE: example.md\n\nThe browser check failed."), "The browser check failed.");
});
