import { createHash } from "node:crypto";

export function linkAgentPullRequests({ roster, queue }) {
  const agents = new Set(roster.filter(({ provider }) => provider).map(({ actor }) => actor));
  return new Map(queue.flatMap(({ pr, owner }) => pr && agents.has(owner) ? [[pr.toLowerCase(), owner]] : []));
}

export function pullRequestFollowUps(pr) {
  if (pr.mergedAt) return [];
  const events = [
    ["checks", ["FAILURE", "ERROR"].includes(pr.checks), "Checks failed", pr.checks],
    ["review", pr.reviewKeys.length || (pr.reviewDecision === "CHANGES_REQUESTED" && !pr.awaitingReReview),
      pr.reviewDecision === "CHANGES_REQUESTED" ? "Changes requested" : "Review comments",
      [pr.reviewDecision, [...pr.reviewKeys].sort()]],
    ["conflict", pr.mergeable === "CONFLICTING" || pr.mergeState === "DIRTY", "Merge conflict", pr.base],
  ];
  return events.filter(([, active]) => active).map(([kind, , label, revision]) => ({
    kind,
    label,
    id: createHash("sha256").update(JSON.stringify([pr.url.toLowerCase(), pr.owner, kind, pr.head, revision])).digest("hex"),
  }));
}
