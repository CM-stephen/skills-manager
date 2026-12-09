import { beforeEach, expect, it, vi } from "vitest";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));

import { execFile } from "node:child_process";
import { githubPr, requestAuditedCadeReview } from "./github-pull-requests.mjs";

const head = "a".repeat(40);
const openPull = { state: "open", draft: false, head, author: "CM-stephen", requested: [] };

it("separates a pending re-review from actionable changes on the current head", () => {
  const changes = { id: "review-1", state: "CHANGES_REQUESTED", author: { login: "gnarcade" }, commit: { oid: "b".repeat(40) } };
  const pull = {
    url: "https://github.com/pumpcade/cade-v2-monorepo/pull/4109",
    headRefOid: head,
    author: { login: "CM-stephen" },
    comments: { nodes: [] },
    latestReviews: { nodes: [] },
    reviewVerdicts: { nodes: [changes], pageInfo: { hasPreviousPage: false } },
    reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
    reviewDecision: "CHANGES_REQUESTED",
    reviewRequests: { totalCount: 1, nodes: [{ requestedReviewer: { login: "gnarcade" } }] },
  };
  const pending = githubPr(pull, "claude");
  expect(pending.awaitingReReview).toBe(true);
  expect(pending.coworkerFeedback).toBe(false);
  expect(pending.followUps).toEqual([]);
  expect(pending.reviewDecision).toBe("CHANGES_REQUESTED");

  const current = githubPr({ ...pull, reviewVerdicts: { ...pull.reviewVerdicts,
    nodes: [{ ...changes, commit: { oid: head } }] } }, "claude");
  expect(current.awaitingReReview).toBe(false);
  expect(current.coworkerFeedback).toBe(true);
  expect(current.followUps[0].kind).toBe("review");
  expect(githubPr({ ...pull, reviewRequests: { nodes: [] } }, "claude").awaitingReReview).toBe(false);
});

function responses(...values) {
  for (const value of values) {
    execFile.mockImplementationOnce((_file, _args, _options, done) => done(null, { stdout: JSON.stringify(value) }));
  }
}

beforeEach(() => execFile.mockReset());

it("requests gnarcade for the open audited revision", async () => {
  responses(openPull, [], openPull, {});
  await expect(requestAuditedCadeReview(4263, head)).resolves.toBe(true);
  expect(execFile.mock.calls.at(-1)[1]).toContain("reviewers[]=gnarcade");
});

it("skips an existing request and a PR whose head changed before the request", async () => {
  responses({ ...openPull, requested: ["gnarcade"] });
  await expect(requestAuditedCadeReview(4263, head)).resolves.toBe(true);
  expect(execFile).toHaveBeenCalledTimes(1);

  execFile.mockClear();
  responses(openPull, [], { ...openPull, head: "b".repeat(40) });
  await expect(requestAuditedCadeReview(4263, head)).resolves.toBe(false);
  expect(execFile.mock.calls).toHaveLength(3);
  expect(execFile.mock.calls.every(([, args]) => !args.includes("POST"))).toBe(true);
});
