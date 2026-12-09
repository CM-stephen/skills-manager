import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Copy, ExternalLink, RefreshCw } from "lucide-react";


type WorkState = "queued" | "working" | "review" | "waiting" | "done";
export type RoomActivity = {
  timestamp: string;
  actor: string;
  issueUrl: string;
  label: string;
  state: WorkState;
  detail?: string;
  pr?: string;
};

const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const cutoffFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const linkStyle = "font-medium text-emerald-700 underline decoration-current/40 underline-offset-2 hover:decoration-current dark:text-emerald-300";

export function ScrumProgress({ activity, queue, pulls }: {
  activity: RoomActivity[];
  queue: { state: WorkState; audit?: { status: string }; pr?: string }[];
  pulls?: { openedToday: number; mergedToday: number; open: number };
}) {
  const [copied, setCopied] = useState(false);
  const today = new Date().toDateString();
  const touched = new Set(activity.filter(({ timestamp }) => new Date(timestamp).toDateString() === today).map(({ issueUrl }) => issueUrl)).size;
  const count = (state: WorkState) => queue.filter((ticket) => ticket.state === state).length;
  const needsFix = queue.filter(({ audit }) => audit?.status === "changes" || audit?.status === "blocked").length;
  const ready = queue.filter(({ audit, pr }) => !pr && audit?.status === "passed").length;
  const lines = [
    pulls ? "PRs today: " + pulls.openedToday + " opened, " + pulls.mergedToday + " merged. " + pulls.open + " currently open." : "PR counts unavailable.",
    "Tickets: " + touched + " updated today, " + count("working") + " in progress, " + count("queued") + " queued.",
    "Review: " + (count("review") - needsFix - ready) + " in queue, " + ready + " ready to open a PR, " + needsFix + " audits need attention.",
    ...(count("waiting") ? ["Other blockers: " + count("waiting") + "."] : []),
  ];
  return <section className="px-4 py-3" aria-label="Scrum summary">
    <p className="text-[13px] font-semibold text-primary">{shortDate.format(new Date())}</p>
    <ul className="mt-2 list-disc space-y-1.5 pl-4 text-[13px] leading-5 text-secondary">
      {lines.map((line) => <li key={line}>{line}</li>)}
    </ul>
    <button type="button" className="app-button-secondary mt-3 min-h-11 sm:min-h-8" onClick={async () => {
      try { await navigator.clipboard.writeText(lines.join("\n")); setCopied(true); }
      catch { setCopied(false); }
    }}><Copy aria-hidden="true" className="size-3.5" /> {copied ? "Copied" : "Copy scrum update"}</button>
  </section>;
}
type PullFollowUp = { id: string; label: string };

type PullRequest = {
  owner?: string;
  followUps?: PullFollowUp[];
  number: number;
  title: string;
  url: string;
  author: string | null;
  isDraft: boolean;
  updatedAt: string;
  mergedAt: string | null;
  comments: number;
  reviewThreads: number;
  reviewDecision?: string | null;
  reviewsRequested?: number;
  mergeable?: string | null;
  mergeState?: string | null;
  checks?: string | null;
  unresolvedThreads?: boolean;
  moreThreads?: boolean;
};

type PullRequests = {
  repository: string;
  updatedAt: string;
  mergedSince: string;
  open: PullRequest[];
  merged: PullRequest[];
  stale?: boolean;
  warning?: string;
  sent?: string[];
};

const pullFilters = [
  { id: "attention", label: "Needs follow-up" },
  { id: "open", label: "Open" },
  { id: "merged", label: "Merged" },
] as const;
type PullFilter = typeof pullFilters[number]["id"];

const prStateText: Record<PullFilter, string> = {
  open: "No open pull requests linked to room work.",
  attention: "No open pull requests have reported follow-up.",
  merged: "No pull requests merged in this period.",
};

function isPullRequest(value: unknown): value is PullRequest {
  return typeof value === "object" && value !== null
    && "number" in value && typeof value.number === "number"
    && "title" in value && typeof value.title === "string"
    && "url" in value && typeof value.url === "string" && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(value.url)
    && (!("owner" in value) || typeof value.owner === "string")
    && (!("followUps" in value) || (Array.isArray(value.followUps) && value.followUps.every(isPullFollowUp)))
    && "author" in value && (value.author === null || typeof value.author === "string")
    && "isDraft" in value && typeof value.isDraft === "boolean"
    && "updatedAt" in value && typeof value.updatedAt === "string" && Number.isFinite(Date.parse(value.updatedAt))
    && "mergedAt" in value && (value.mergedAt === null || (typeof value.mergedAt === "string" && Number.isFinite(Date.parse(value.mergedAt))))
    && "comments" in value && typeof value.comments === "number"
    && "reviewThreads" in value && typeof value.reviewThreads === "number"
    && (!("unresolvedThreads" in value) || typeof value.unresolvedThreads === "boolean")
    && (!("moreThreads" in value) || typeof value.moreThreads === "boolean")
    && (!("reviewsRequested" in value) || typeof value.reviewsRequested === "number")
    && (!("reviewDecision" in value) || value.reviewDecision === null || typeof value.reviewDecision === "string")
    && (!("mergeable" in value) || value.mergeable === null || typeof value.mergeable === "string")
    && (!("mergeState" in value) || value.mergeState === null || typeof value.mergeState === "string")
    && (!("checks" in value) || value.checks === null || typeof value.checks === "string");
}

function isPullFollowUp(value: unknown): value is PullFollowUp {
  return typeof value === "object" && value !== null
    && "id" in value && typeof value.id === "string" && "label" in value && typeof value.label === "string";
}

function followUp(pr: PullRequest): string[] {
  return [
    !pr.followUps && (pr.mergeable === "CONFLICTING" || pr.mergeState === "DIRTY") && "Merge conflict",
    !pr.followUps && ["FAILURE", "ERROR"].some((state) => state === pr.checks) && "Checks failed",
    !pr.followUps && pr.reviewDecision === "CHANGES_REQUESTED" && "Changes requested",
    !pr.followUps && pr.unresolvedThreads && "Unresolved threads",
    pr.moreThreads && !pr.unresolvedThreads && "More review threads",
    pr.reviewDecision === "REVIEW_REQUIRED" && "Required review pending",
    pr.mergeState === "BEHIND" && "Update branch",
    !pr.isDraft && pr.reviewDecision == null && !!pr.reviewsRequested && "Review requested",
    pr.mergeState === "BLOCKED" && !pr.reviewDecision && !pr.reviewsRequested && "Merge blocked",
  ].filter((status): status is string => typeof status === "string");
}

function isPullRequestBoard(value: unknown): value is PullRequests {
  return typeof value === "object" && value !== null
    && "repository" in value && typeof value.repository === "string"
    && "updatedAt" in value && typeof value.updatedAt === "string" && Number.isFinite(Date.parse(value.updatedAt))
    && "mergedSince" in value && typeof value.mergedSince === "string" && Number.isFinite(Date.parse(value.mergedSince))
    && "open" in value && Array.isArray(value.open) && value.open.every(isPullRequest)
    && "merged" in value && Array.isArray(value.merged) && value.merged.every(isPullRequest)
    && (!("sent" in value) || (Array.isArray(value.sent) && value.sent.every((id) => typeof id === "string")))
    && (!("stale" in value) || typeof value.stale === "boolean")
    && (!("warning" in value) || typeof value.warning === "string");
}

type PullLoad =
  | { state: "loading"; data?: PullRequests }
  | { state: "ready"; data: PullRequests }
  | { state: "error"; error: string; data?: PullRequests };
type PullScope = "open" | "merged";

export function PullRequestProgress({ token, agentNames, embedded = false, onInspect, onItems, onSendFollowUp, linkedOwners }: {
  token: string;
  agentNames: Record<string, string>;
  linkedOwners: ReadonlyMap<string, string>;
  embedded?: boolean;
  onInspect?: (event: MouseEvent<HTMLAnchorElement>, url: string) => void;
  onItems?: (items: PullRequest[]) => void;
  onSendFollowUp: (url: string, event: string) => Promise<unknown>;
}) {
  const [sent, setSent] = useState<Record<string, { state: "sending" | "sent" } | { state: "error"; message: string }>>({});

  async function sendFollowUp(url: string, id: string) {
    setSent((current) => ({ ...current, [id]: { state: "sending" } }));
    try {
      await onSendFollowUp(url, id);
      setSent((current) => ({ ...current, [id]: { state: "sent" } }));
    } catch (error) {
      setSent((current) => ({ ...current, [id]: { state: "error", message: error instanceof Error ? error.message : "Could not send the follow-up." } }));
    }
  }
  const [filter, setFilter] = useState<PullFilter>("attention");
  const [limit, setLimit] = useState(30);
  const [refresh, setRefresh] = useState({ open: 0, merged: 0 });
  const settledRefresh = useRef({ open: 0, merged: 0 });
  const [boards, setBoards] = useState<Record<PullScope, PullLoad>>({ open: { state: "loading" }, merged: { state: "loading" } });
  const scope = filter === "merged" ? "merged" : "open";
  const cycle = refresh[scope];
  const board = boards[scope];

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function load() {
      const force = cycle > settledRefresh.current[scope];
      try {
        const response = await fetch("/api/room/pull-requests?scope=" + scope + (force ? "&refresh=1" : ""), {
          headers: { Authorization: "Bearer " + token },
          signal: controller.signal,
        });
        const result: unknown = await response.json();
        if (!response.ok) {
          const error = result && typeof result === "object" && "error" in result && typeof result.error === "string"
            ? result.error : "Could not load pull requests.";
          throw new Error(error);
        }
        if (!isPullRequestBoard(result)) throw new Error("The room returned an invalid pull request list.");
        if (!controller.signal.aborted) {
          setBoards((current) => ({ ...current, [scope]: { state: "ready", data: result } }));
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setBoards((current) => ({ ...current, [scope]: { state: "error", data: current[scope].data, error: error instanceof Error ? error.message : "Could not load pull requests." } }));
        }
      } finally {
        if (!controller.signal.aborted) {
          settledRefresh.current[scope] = cycle;
          if (scope === "open") timer = window.setTimeout(() => {
            if (document.visibilityState === "visible") void load();
          }, 60000);
        }
      }
    }
    void load();
    function resume() {
      if (scope !== "open" || document.visibilityState !== "visible" || timer === undefined) return;
      window.clearTimeout(timer);
      timer = undefined;
      void load();
    }
    document.addEventListener("visibilitychange", resume);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [cycle, scope, token]);

  const pullRequests = board.data;
  const open = boards.open.data?.open.filter(({ url }) => linkedOwners.has(url.toLowerCase())) ?? [];
  const merged = boards.merged.data?.merged.filter(({ url }) => linkedOwners.has(url.toLowerCase())) ?? [];
  useEffect(() => {
    onItems?.([...(boards.open.data?.open ?? []), ...(boards.merged.data?.merged ?? [])]);
  }, [boards, onItems]);
  const attention = open.filter((pr) => pr.followUps?.length || followUp(pr).length);
  const lists: Record<PullFilter, PullRequest[]> = { attention, open, merged };
  const active = lists[filter];

  return (
    <section className={embedded ? "min-w-0 max-h-[65dvh] overflow-y-auto border-t border-border-subtle" : "app-panel mt-4 min-w-0"} aria-labelledby="room-pull-title">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2 id="room-pull-title" className={embedded ? "sr-only" : "text-[17px] font-semibold text-primary"}>Pull requests</h2>
          {pullRequests && <p className="mt-0.5 break-words text-[13px] text-muted">{pullRequests.repository}</p>}
        </div>
        <button type="button" className="app-button-secondary min-h-11 gap-2 sm:min-h-9" disabled={board.state === "loading"}
          onClick={() => {
            setBoards((current) => ({ ...current, [scope]: { state: "loading", data: pullRequests } }));
            setRefresh((current) => ({ ...current, [scope]: current[scope] + 1 }));
          }}>
          <RefreshCw aria-hidden="true" className="size-4" /> {board.state === "loading" ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      <div className="px-4 py-3 sm:px-5">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Pull request filters">
          {pullFilters.map(({ id, label }) => (
            <button type="button" key={id} aria-pressed={id === filter}
              className={"min-h-11 rounded-lg border px-2.5 py-1.5 text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-9 " +
                (id === filter ? "border-border bg-surface-hover text-primary" : "border-transparent text-muted hover:bg-surface-hover hover:text-primary")}
              onClick={() => { setFilter(id); setLimit(30); }}>
              {label}{boards[id === "merged" ? "merged" : "open"].data && <span className="ml-1.5 tabular-nums text-muted">{lists[id].length}</span>}
            </button>
          ))}
        </div>
        {pullRequests && (
          <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-[12px] text-muted">
            {filter === "merged" && <p>Merged since {cutoffFormat.format(new Date(pullRequests.mergedSince))}</p>}
            <p className="ml-auto">Updated {shortDate.format(new Date(pullRequests.updatedAt))} at {timeFormat.format(new Date(pullRequests.updatedAt))}</p>
          </div>
        )}
        {(board.state === "error" || pullRequests?.stale || pullRequests?.warning) && (
          <p role="alert" className="mt-3 text-[13px] text-amber-800 dark:text-amber-300">
            {board.state === "error" ? board.error : pullRequests?.warning ?? "Showing the last GitHub update."}
          </p>
        )}
        {!pullRequests && board.state === "loading" && <p role="status" className="mt-3 text-[13px] text-muted">Loading pull requests…</p>}
        {pullRequests && !active.length && <p className="mt-3 text-[13px] text-muted">{prStateText[filter]}</p>}
        {!!active.length && (
          <ul className="mt-2 divide-y divide-border-subtle border-t border-border-subtle">
            {active.slice(0, limit).map((pr) => {
              const owner = pr.owner ?? linkedOwners.get(pr.url.toLowerCase()) ?? "";
              const ownerName = agentNames[owner] ?? owner;
              return (
              <li key={pr.number} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
                <div className="min-w-0 max-w-full">
                  <a href={pr.url} onClick={(event) => onInspect?.(event, pr.url)} target="_blank" rel="noreferrer" className={"break-words text-[14px] " + linkStyle}>
                    <span className="whitespace-nowrap">#{pr.number}</span> {pr.title}<ExternalLink aria-hidden="true" className="ml-1.5 inline size-3.5 align-text-bottom" />
                  </a>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 break-words text-[12px] text-muted">
                    <span>{ownerName}</span>
                    {pr.isDraft && <span>Draft</span>}
                    {followUp(pr).map((status) => <span key={status} className="font-medium text-amber-800 dark:text-amber-300">{status}</span>)}
                    {pr.checks === "SUCCESS" && <span>Checks passed</span>}
                    {pr.checks && ["PENDING", "EXPECTED"].includes(pr.checks) && <span>Checks pending</span>}
                    {pr.reviewDecision === "APPROVED" && <span>GitHub approved</span>}
                  </div>
                </div>
                <time className="shrink-0 whitespace-nowrap text-[12px] text-muted" dateTime={pr.mergedAt ?? pr.updatedAt}>
                  {pr.mergedAt ? "Merged " : "Updated "}{shortDate.format(new Date(pr.mergedAt ?? pr.updatedAt))}
                </time>
                {pr.followUps && pr.followUps.length > 0 && (
                  <ul className="mt-2 w-full divide-y divide-border-subtle rounded-lg border border-border-subtle px-2.5">
                    {pr.followUps.map(({ id, label }) => {
                      const status = sent[id];
                      const done = status?.state === "sent" || boards.open.data?.sent?.includes(id);
                      return (
                        <li key={id} className="py-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                            <span className="text-[12px] font-medium text-amber-800 dark:text-amber-300">{label}</span>
                            {done ? <span role="status" className="text-[12px] text-muted">Queued for {ownerName}</span> : (
                              <button type="button" aria-label={`Send to owner: ${label} on PR #${pr.number}`}
                                className="app-button-secondary min-h-11 sm:min-h-8"
                                disabled={status?.state === "sending" || board.state !== "ready" || pullRequests?.stale}
                                onClick={() => void sendFollowUp(pr.url, id)}>
                                {status?.state === "sending" ? "Sending…" : "Send to owner"}
                              </button>
                            )}
                          </div>
                          {status?.state === "error" && !done && <p role="alert" className="mt-1 text-[12px] text-amber-800 dark:text-amber-300">{status.message}</p>}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
              );
            })}
          </ul>
        )}
        {active.length > limit && (
          <div className="flex flex-wrap items-center gap-3 border-t border-border-subtle pt-3">
            <button type="button" className="app-button-secondary min-h-11 sm:min-h-9" onClick={() => setLimit((count) => count + 30)}>Load more</button>
            <p className="text-[12px] text-muted">Showing {limit} of {active.length}</p>
          </div>
        )}
      </div>
    </section>
  );
}
