import { describe, expect, it } from "vitest";
import { linkAgentPullRequests, pullRequestFollowUps } from "./pull-request-watch.mjs";

describe("room pull request watching", () => {
  it("only attributes linked pull requests to their assigned agents", () => {
    const link = "https://github.com/example/project/pull/12";
    const rows = linkAgentPullRequests({
      roster: [{ actor: "you" }, { actor: "claude", provider: "claude" }],
      queue: [
        { pr: link.toUpperCase(), owner: "claude" },
        { pr: "https://github.com/example/project/pull/13", owner: "you" },
        { pr: "https://github.com/example/project/pull/14", owner: null },
      ],
    });
    expect([...rows]).toEqual([[link, "claude"]]);
  });

  it("groups actionable events, preserves IDs on refresh, and detects new commits and comments", () => {
    const pr = {
      url: "https://github.com/example/project/pull/12",
      owner: "claude",
      checks: "FAILURE",
      mergeable: "CONFLICTING",
      head: "first",
      base: "base",
      reviewDecision: "CHANGES_REQUESTED",
      reviewKeys: ["comment-one", "comment-two"],
    };
    const initial = pullRequestFollowUps(pr);
    expect(initial.map(({ kind }) => kind)).toEqual(["checks", "review", "conflict"]);
    expect(pullRequestFollowUps({ ...pr, updatedAt: "later", reviewKeys: [...pr.reviewKeys].reverse() })).toEqual(initial);
    expect(pullRequestFollowUps({ ...pr, head: "second" }).map(({ id }) => id)).not.toContain(initial[0].id);
    const withNewComment = pullRequestFollowUps({ ...pr, reviewKeys: ["comment-one", "comment-three"] });
    expect(withNewComment[1].id).not.toBe(initial[1].id);
    expect(withNewComment[0].id).toBe(initial[0].id);
    expect(pullRequestFollowUps({ ...pr, mergedAt: "now" })).toEqual([]);
  });
});
