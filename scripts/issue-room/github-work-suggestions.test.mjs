import assert from "node:assert/strict";
import { test } from "vitest";
import { rankIssueFallback, readyIssues } from "./github-work-suggestions.mjs";

test("ready unassigned P0 issues appear before lower priorities assigned to the room owner", () => {
  const make = (number, assignees, priority, status = "Ready", blocker = "None") => ({
    content: { type: "Issue", repository: "example/repo", number },
    assignees, priority, status, "blocker Type": blocker,
  });
  const items = [
    make(1, ["Owner"], "P1"), make(2, [], "P0 Launch Blocker"),
    make(3, ["Other"], "P0"), make(4, [], "P0", "In progress"),
    make(5, [], "P1"), make(6, [], "P0", "Ready", "Dependency"),
    make(7, ["Owner", "Other"], "P0"),
  ];
  assert.deepEqual(readyIssues(items, { login: "owner", repository: "example/repo" }).map(({ number }) => number), [2, 1]);
});

test("fallback puts unassigned P0 first and excludes coworkers' and blocked tickets", () => {
  const make = (number, assignees, priority, labels = []) => ({ number, state: "open", labels,
    assignees: assignees.map((login) => ({ login })), body: `Priority: Pre-launch ${priority} coverage` });
  assert.deepEqual(rankIssueFallback([
    make(1, ["Owner"], "P1"), make(2, ["Owner"], "P0"), make(3, [], "P0"), make(4, [], "P1"),
    make(5, ["Coworker"], "P0"), make(6, [], "P0", ["parked"]), make(7, ["Owner", "Coworker"], "P0"),
  ], "owner").map(({ number }) => number), [3, 2, 1]);
});
