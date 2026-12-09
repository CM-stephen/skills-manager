import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { IssueRoomTickets } from "./IssueRoomTickets";
import type { WorkItem } from "./IssueRoomWork";

it("shows a pending coworker re-review exactly once, outside the agent review queue", () => {
  const ticket: WorkItem = {
    url: "https://github.com/example/project/issues/4022",
    label: "example/project #4022",
    owner: "claude",
    state: "review",
    pr: "https://github.com/example/project/pull/4109",
    pullReviewStatus: "approved",
    githubReview: { decision: "CHANGES_REQUESTED", requested: ["gnarcade"], count: 1, mergeState: "BLOCKED",
      checks: "SUCCESS", head: "fix", draft: false, queuedForMerge: false, unresolved: false, coworkerFeedback: false, awaitingReReview: true },
  };
  const markup = renderToStaticMarkup(<IssueRoomTickets tickets={[ticket]} titles={{ [ticket.url]: "Cash Mode" }}
    names={{}} activity={{}} refreshing={false} onRefresh={async () => {}} onSelect={() => {}} />);
  expect(markup).toContain('aria-label="Waiting on coworkers"');
  expect(markup).toContain("Awaiting re-review · @gnarcade");
  expect(markup).not.toContain('aria-label="Review queue"');
  expect(markup).not.toContain("Agent review passed");
});
