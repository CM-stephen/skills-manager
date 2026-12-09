import { CircleCheck, CircleDot, GitPullRequest, LayoutList, MessageSquare, PauseCircle, RefreshCw, Timer } from "lucide-react";
import { ticketStatus } from "../lib/issueRoomTicket";
import type { WorkItem } from "./IssueRoomWork";

export type ThreadPhase = "idle" | "thinking" | "working" | "coding" | "testing" | "reviewing" | "blocked";
export const threadPhases: Record<ThreadPhase, { label: string; color: string }> = {
  idle: { label: "Idle", color: "text-muted" },
  thinking: { label: "Thinking", color: "text-sky-700 dark:text-sky-300" },
  working: { label: "Working", color: "text-accent-light" },
  coding: { label: "Coding", color: "text-accent-light" },
  testing: { label: "Testing", color: "text-violet-700 dark:text-violet-300" },
  reviewing: { label: "Reviewing", color: "text-sky-700 dark:text-sky-300" },
  blocked: { label: "Blocked", color: "text-amber-800 dark:text-amber-300" },
};

const presentation = {
  working: { icon: CircleDot, color: "text-accent-light" },
  review: { icon: GitPullRequest, color: "text-sky-700 dark:text-sky-300" },
  waiting: { icon: PauseCircle, color: "text-amber-800 dark:text-amber-300" },
  queued: { icon: Timer, color: "text-muted" },
  done: { icon: CircleCheck, color: "text-muted" },
};

const groups = [
  { title: "In progress", states: ["working"] },
  { title: "Review queue", states: ["review"] },
  { title: "Queue", states: ["queued"] },
  { title: "Blocked", states: ["waiting"] },
  { title: "Waiting on coworkers", states: [] },
  { title: "Completed", states: ["done"] },
];

export function waitingForCoworker(ticket: WorkItem) {
  const review = ticket.githubReview;
  return ticket.state === "review" && Boolean(ticket.pr && review?.requested.length
    && !review.draft && !review.queuedForMerge && !review.coworkerFeedback && !review.unresolved
    && !["DIRTY", "BEHIND"].includes(review.mergeState ?? "")
    && !["FAILURE", "ERROR", "PENDING", "EXPECTED"].includes(review.checks ?? "")
    && !ticket.reviewFix && !ticket.runNotice
    && (review.awaitingReReview || (ticket.pullReviewStatus === "approved" && review.decision !== "CHANGES_REQUESTED")));
}
export const auditStatus = {
  ready: "Ready for audit", running: "Auditing", passed: "Ready to open PR",
  changes: "Changes needed", blocked: "Audit blocked", fixing: "Fixing audit findings",
};
const pullStatus = {
  ci: "CI failed", changes: "Changes requested", blocked: "Review blocked",
  outdated: "New revision needs review", running: "Reviewing",
  recheck: "CI passed · Review needed",
  approved: "Agent review passed", unverified: "Review needs a verdict",
};
const fixStatus = {
  running: "Fix in progress", failed: "Fix needs attention", done: "Fix ready for review",
  reviewing: "Reviewing fix", approved: "Local fix passed agent review", publishing: "PR update requested",
  review_blocked: "Review blocked", changes_requested: "Changes requested",
};

export function ticketReviewStatus(ticket: WorkItem) {
  if (waitingForCoworker(ticket)) {
    return (ticket.githubReview?.awaitingReReview ? "Awaiting re-review" : "Awaiting review")
      + " · " + ticket.githubReview?.requested.map((name) => "@" + name).join(", ");
  }
  if (ticket.runNotice) return ticket.runNotice.label;
  if (ticket.reviewFix?.status === "running") {
    if (!ticket.reviewFix.started) return "Starting fix chat";
    const phase = ticket.reviewFix.activity;
    return phase && phase !== "idle" ? "Fix · " + threadPhases[phase].label : "Fix in progress";
  }
  if (ticket.reviewFix) return fixStatus[ticket.reviewFix.status];
  return ticket.pullReviewStatus && pullStatus[ticket.pullReviewStatus];
}

export function ticketReviewNeedsAction(ticket: WorkItem) {
  if (ticket.runNotice) return true;
  return ticket.reviewFix ? ["failed", "done", "review_blocked", "changes_requested"].includes(ticket.reviewFix.status)
    : ["ci", "changes", "blocked", "outdated", "recheck", "unverified"].includes(ticket.pullReviewStatus ?? "");
}

export function ticketNextAction(ticket: WorkItem) {
  if (waitingForCoworker(ticket)) return;
  if (ticket.runNotice?.label === "No recent activity") return { action: "Check agent activity" };
  if (ticket.runNotice?.label === "Usage capped") return { action: "Wait for usage reset or reassign" };
  if (ticket.reviewFix?.status === "running") return { action: "Run checks and submit fix", actor: ticket.reviewFix.actor };
  if (ticket.reviewFix?.status === "reviewing") return { action: "Return peer verdict", actor: ticket.reviewFix.reviewer };
  if (ticket.reviewFix?.status === "failed") return { action: "Retry fix", actor: "you" };
  if (!ticket.pr && ticket.audit) {
    switch (ticket.audit.status) {
      case "ready": return { action: "Assign peer audit", actor: "you" };
      case "running": return { action: "Return audit verdict", actor: ticket.reviewer };
      case "passed": return ticket.openPrRequested ? { action: "Open PR", actor: ticket.owner ?? undefined } : { action: "Ask author to open PR", actor: "you" };
      case "changes": return { action: "Send back to developer", actor: "you" };
      case "blocked": return { action: "Retry audit", actor: "you" };
    }
  }
  switch (ticket.reviewFix?.status) {
    case "review_blocked": return { action: "Retry fix review", actor: "you" };
    case "changes_requested": return { action: "Send back to developer", actor: "you" };
    case "done": return { action: "Request fix review", actor: "you" };
    case "approved": return { action: "Ask author to update PR", actor: "you" };
    case "publishing": return { action: "Update the PR branch", actor: ticket.owner ?? undefined };
  }
  switch (ticket.pullReviewStatus) {
    case "ci":
    case "changes": return { action: "Assign a fix", actor: "you" };
    case "blocked": return { action: "Assign follow-up", actor: "you" };
    case "outdated":
    case "recheck":
    case "unverified": return { action: "Request peer review", actor: "you" };
    case "running": return { action: "Return peer verdict", actor: ticket.reviewer };
    case "approved": return { action: githubReviewStatus(ticket) };
  }
  if (ticket.pr && ticket.state === "review") return { action: githubReviewStatus(ticket) };
}

export function githubReviewStatus(ticket: WorkItem) {
  const review = ticket.githubReview;
  if (!review) return "GitHub requirements unverified";
  if (review.queuedForMerge) return "In GitHub merge queue";
  if (review.draft) return "Draft on GitHub";
  const reviewers = review.requested.map((name) => "@" + name).join(", ");
  if (review.awaitingReReview) return reviewers ? "Awaiting re-review · " + reviewers : "Awaiting GitHub re-review";
  if (review.decision === "REVIEW_REQUIRED") return reviewers ? "Approval needed · " + reviewers : "GitHub approval needed";
  if (review.decision === "CHANGES_REQUESTED") return "GitHub changes requested";
  if (review.checks && ["PENDING", "EXPECTED"].includes(review.checks)) return "GitHub checks pending";
  if (review.checks && ["FAILURE", "ERROR"].includes(review.checks)) return "GitHub checks failed";
  if (review.unresolved) return "Resolve GitHub review threads";
  if (review.count) return reviewers ? "Review requested · " + reviewers : "GitHub review requested";
  if (review.mergeState === "CLEAN") return "GitHub checks and approvals clear";
  if (review.mergeState === "BEHIND") return "Update branch on GitHub";
  if (review.mergeState === "DIRTY") return "Resolve merge conflict";
  if (review.mergeState === "BLOCKED") return "GitHub merge blocked";
  return "Check GitHub merge requirements";
}

export function IssueRoomTickets({ tickets, selected, titles, names, activity, refreshing, onRefresh, onSelect }: {
  tickets: WorkItem[];
  selected?: string;
  titles: Record<string, string>;
  names: Record<string, string>;
  activity: Record<string, ThreadPhase>;
  refreshing: boolean;
  onRefresh: () => Promise<void>;
  onSelect: (url?: string) => void;
}) {
  const feedback = tickets.filter((ticket) => ticket.state !== "done" && ticket.githubReview?.coworkerFeedback);
  const waiting = tickets.filter(waitingForCoworker);
  const row = (active: boolean) => "flex min-h-11 min-w-0 shrink-0 items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent lg:w-full "
    + (active ? "bg-surface-hover font-medium text-primary shadow-[inset_2px_0_0_var(--color-accent)]" : "text-secondary hover:bg-surface-hover hover:text-primary");
  return (
    <nav aria-label="Ticket views" className="min-w-0 border-b border-border-subtle pb-2 lg:border-b-0 lg:pr-1">
      <div className="flex items-center justify-between px-2.5 pb-1.5 pt-1">
        <h2 className="text-[13px] font-semibold text-primary">Tickets</h2>
        <div className="flex items-center gap-2">
          <span className="text-[12px] tabular-nums text-muted" aria-label={tickets.length + " visible tickets"}>{tickets.length}</span>
          <button type="button" aria-label="Refresh tickets" title="Refresh tickets" disabled={refreshing}
            onClick={() => void onRefresh()} className="inline-flex size-11 items-center justify-center rounded-md text-secondary hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent sm:size-8">
            <RefreshCw aria-hidden="true" className={"size-4 " + (refreshing ? "animate-spin" : "")} />
          </button>
        </div>
      </div>
      <div className="flex gap-1 overflow-x-auto [scrollbar-width:thin] lg:max-h-[calc(100dvh-135px)] lg:flex-col lg:overflow-y-auto">
        <button type="button" aria-current={selected ? undefined : "true"} className={row(!selected)} onClick={() => onSelect()}>
          <LayoutList aria-hidden="true" className="size-4 shrink-0 text-muted" />
          <span className="text-[13px]">All activity</span>
        </button>
        {feedback.length > 0 && <section aria-label="Coworker feedback" className="flex shrink-0 gap-1 lg:mt-2 lg:min-w-0 lg:shrink lg:flex-col">
          <h3 className="self-center px-2.5 pb-0.5 text-[12px] font-medium text-muted lg:self-auto">Coworker feedback</h3>
          {feedback.map((ticket) => {
            const title = titles[ticket.url.toLowerCase()] || ticket.label;
            const number = ticket.pr?.split("/").at(-1);
            return <button type="button" key={ticket.url} className={row(selected === ticket.url) + " max-w-48 lg:max-w-none"}
              onClick={() => onSelect(ticket.url)} title={title}>
              <MessageSquare aria-hidden="true" className="size-4 shrink-0 text-amber-800 dark:text-amber-300" />
              <span className="min-w-0">
                <span className="block truncate text-[13px] leading-5">{title}</span>
                <span className="block truncate text-[11px] leading-4 text-muted">
                  {ticket.githubReview?.decision === "CHANGES_REQUESTED" ? "Changes requested" : "Review comments"}{number && " · #" + number}
                </span>
              </span>
            </button>;
          })}
        </section>}
        {groups.map(({ title, states }) => {
          const coworkerGroup = title === "Waiting on coworkers";
          const items = coworkerGroup ? waiting : tickets.filter((ticket) => !waiting.includes(ticket)
            && (states.includes(ticket.state === "working" && (ticket.reviewFix?.status === "failed" || ticket.runNotice?.label === "Runtime blocked")
              ? "waiting" : ticket.state)));
          if (!items.length) return null;
          return (
            <section key={title} aria-label={title} className="flex shrink-0 gap-1 lg:mt-2 lg:min-w-0 lg:shrink lg:flex-col">
              <h3 className="hidden px-2.5 pb-0.5 text-[12px] font-medium text-muted lg:block">{title}</h3>
              {items.map((ticket) => {
                const number = ticket.label.match(/#[1-9]\d*$/)?.[0] ?? ticket.label;
                const reviewing = ticket.state === "review";
                const prNumber = ticket.pr?.match(/\/pull\/([1-9]\d*)$/)?.[1];
                const title = titles[ticket.url.toLowerCase()];
                const reviewAssignee = ticket.reviewFix?.status === "reviewing"
                  ? ticket.reviewFix.reviewer ?? ticket.reviewer
                  : ticket.reviewFix?.actor ?? ticket.reviewer;
                const assignee = reviewing ? reviewAssignee : ticket.owner;
                const requested = ticket.state === "queued" ? ticket.pickupRequestedBy : undefined;
                const owner = coworkerGroup ? undefined
                  : assignee ? names[assignee] ?? assignee : requested ? "Asked " + (names[requested] ?? requested) : "Unassigned";
                const kind = coworkerGroup ? "" : reviewing ? "Review:" : "Ticket:";
                const identifier = reviewing && prNumber ? "PR #" + prNumber : number;
                const { icon: Icon, color } = coworkerGroup ? { icon: GitPullRequest, color: "text-muted" } : presentation[ticket.state];
                const needsAction = ticketReviewNeedsAction(ticket) || ticket.audit && !ticket.pr && ["changes", "blocked"].includes(ticket.audit.status);
                const phase = coworkerGroup ? undefined : needsAction ? threadPhases.blocked : activity[ticket.url] ? threadPhases[activity[ticket.url]] : undefined;
                const next = ticketNextAction(ticket);
                return (
                  <button type="button" key={ticket.url} aria-current={selected === ticket.url ? "true" : undefined}
                    className={row(selected === ticket.url) + " max-w-48 lg:max-w-none"}
                    onClick={() => onSelect(ticket.url)}>
                  <Icon aria-hidden="true" className={"size-4 shrink-0 " + (phase?.color ?? (ticket.state === "working" ? "text-muted" : color))} />
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] leading-5" title={title ? kind + " " + title : undefined}>
                        {kind} {title || identifier}
                      </span>
                      <span className="block truncate text-[12px] leading-4 text-muted">
                        {coworkerGroup ? identifier : <>{title ? identifier + " · " : ""}{owner}</>}
                      </span>
                      <span className={"block truncate text-[11px] leading-4 " + (phase?.color ?? (ticket.state === "working" ? "text-muted" : color))}>
                        {ticket.runNotice?.label ?? (ticket.audit && !ticket.pr && ticket.audit.status !== "fixing" ? auditStatus[ticket.audit.status] : ticketReviewStatus(ticket) ?? phase?.label ?? (ticket.state === "working" ? "Activity unreported" : ticketStatus[ticket.state]))}
                      </span>
                      {next && <span className="block truncate text-[11px] leading-4 text-secondary" title={next.action}>
                        {next.action}
                      </span>}
                    </span>
                  </button>
                );
              })}
            </section>
          );
        })}
      </div>
    </nav>
  );
}
