import { useEffect, useRef, useState, type ReactNode } from "react";
import { Copy, ExternalLink, RefreshCw } from "lucide-react";
import { recapBullets } from "../lib/issueRoomRecap";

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

type ScrumMessage = {
  seq: number;
  timestamp: string;
  from: string;
  kind: "message" | "question" | "review" | "result";
  state?: WorkState;
  text: string;
};

const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const cutoffFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const linkStyle = "font-medium text-emerald-700 underline decoration-current/40 underline-offset-2 hover:decoration-current dark:text-emerald-300";
const stateLabel: Record<WorkState, string> = {
  queued: "Queued",
  working: "In progress",
  review: "In review",
  waiting: "Blocked",
  done: "Done",
};

type ScrumEntry =
  | { type: "ticket"; activity: RoomActivity }
  | { type: "message"; message: ScrumMessage };

function entryTimestamp(entry: ScrumEntry) {
  return entry.type === "ticket" ? entry.activity.timestamp : entry.message.timestamp;
}

function describeEntry(entry: ScrumEntry) {
  const actor = entry.type === "ticket" ? entry.activity.actor : entry.message.from;
  const state = entry.type === "ticket" ? entry.activity.state : entry.message.state;
  const label = state ? stateLabel[state] : entry.type === "message" && entry.message.kind === "review"
    ? "Review requested" : "Worker result";
  return { actor, state, label };
}

function recapSummary(entry: ScrumEntry) {
  const text = entry.type === "ticket" ? entry.activity.detail ?? "" : entry.message.text;
  const references = entry.type === "ticket"
    ? [entry.activity.issueUrl, entry.activity.pr].filter(Boolean)
    : [...new Set(text.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+/g) ?? [])];
  return { text, references, bullets: recapBullets(text) };
}

export function ScrumProgress({ activity, messages, names, renderMessage }: {
  activity: RoomActivity[];
  messages: ScrumMessage[];
  names: Record<string, string>;
  renderMessage: (text: string) => ReactNode;
}) {
  const [blockersOnly, setBlockersOnly] = useState(false);
  const [copyStatus, setCopyStatus] = useState<{ day: string; copied: boolean } | null>(null);
  const entries: ScrumEntry[] = [
    ...activity.map((item): ScrumEntry => ({ type: "ticket", activity: item })),
    ...messages.filter(({ state, kind }) => state || kind === "review" || kind === "result")
      .map((message): ScrumEntry => ({ type: "message", message })),
  ];
  const days = new Map<string, ScrumEntry[]>();
  for (const entry of entries.sort((a, b) => Date.parse(entryTimestamp(b)) - Date.parse(entryTimestamp(a)))) {
    const { state } = describeEntry(entry);
    if (blockersOnly && state !== "waiting") continue;
    const date = new Date(entryTimestamp(entry));
    if (!Number.isFinite(date.getTime())) continue;
    const day = dateFormat.format(date);
    const group = days.get(day);
    if (group) group.push(entry);
    else days.set(day, [entry]);
  }

  async function copyDay(day: string, updates: ScrumEntry[]) {
    const lines = updates.map((entry) => {
      const { actor, label } = describeEntry(entry);
      const summary = recapSummary(entry);
      const title = (names[actor] ?? actor) + " · " + label;
      return ["- " + [title, ...summary.references, summary.bullets[0]].filter(Boolean).join(" · "),
        ...summary.bullets.slice(1).map((bullet) => "  - " + bullet)].join("\n");
    });
    try {
      await navigator.clipboard.writeText([day, "", ...lines].join("\n"));
      setCopyStatus({ day, copied: true });
    } catch {
      setCopyStatus({ day, copied: false });
    }
  }

  return (
    <section className="min-w-0" aria-labelledby="room-scrum-title">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-4 py-3 sm:px-5">
        <h2 id="room-scrum-title" className="text-[14px] font-semibold text-primary">Daily recap</h2>
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[13px] text-secondary sm:min-h-9">
          <input type="checkbox" checked={blockersOnly} onChange={(event) => setBlockersOnly(event.target.checked)}
            className="size-4 accent-emerald-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" />
          Blockers only
        </label>
      </div>
      {days.size === 0 ? (
        <p className="px-4 py-5 text-[13px] text-muted sm:px-5">
          {blockersOnly ? "No blockers have been posted." : "Ticket changes and status updates will appear here."}
        </p>
      ) : (
        <div className="divide-y divide-border-subtle">
          {[...days].map(([day, updates]) => (
            <section key={day} aria-label={day} className="px-4 py-4 sm:px-5">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <h3 className="text-[14px] font-semibold text-primary">{day}</h3>
                <button type="button" aria-label={"Copy update for " + day}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium text-accent-light hover:underline focus-visible:ring-2 focus-visible:ring-accent sm:min-h-8"
                  onClick={() => void copyDay(day, updates)}>
                  <Copy aria-hidden="true" className="size-3.5" /> Copy recap
                </button>
              </div>
              {copyStatus?.day === day && <p role="status" className="text-[12px] text-muted">{copyStatus.copied ? "Update copied." : "Could not copy the update."}</p>}
              <ul className="mt-1 divide-y divide-border-subtle">
                {updates.map((entry, index) => {
                  const timestamp = entryTimestamp(entry);
                  const { actor, state, label } = describeEntry(entry);
                  const { text, bullets } = recapSummary(entry);
                  return (
                    <li key={entry.type === "message" ? "message-" + entry.message.seq : "ticket-" + timestamp + "-" + index} className="py-3 last:pb-0">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[12px]">
                        <span className="font-semibold text-secondary">{names[actor] ?? actor}</span>
                        <span className={state === "waiting" ? "font-semibold text-amber-800 dark:text-amber-300" : "text-muted"}>{label}</span>
                        <time className="ml-auto whitespace-nowrap text-muted" dateTime={timestamp}>{timeFormat.format(new Date(timestamp))}</time>
                      </div>
                      {entry.type === "ticket" && (
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[13px]">
                          <a href={entry.activity.issueUrl} target="_blank" rel="noreferrer" className={"break-words " + linkStyle}>{entry.activity.label}</a>
                          {entry.activity.pr && <a href={entry.activity.pr} target="_blank" rel="noreferrer" className={linkStyle}>{entry.activity.pr.replace(/^.*\/pull\/(\d+)$/, "PR #$1")}</a>}
                        </div>
                      )}
                      {bullets.length > 0 && (
                        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-secondary">
                          {bullets.map((bullet) => <li key={bullet}>{renderMessage(bullet)}</li>)}
                        </ul>
                      )}
                      {text && (bullets.length > 1 || bullets[0] !== text.trim()) && (
                        <details className="mt-1">
                          <summary className="min-h-8 cursor-pointer py-1.5 text-[12px] text-muted hover:text-secondary">Full update</summary>
                          {renderMessage(text)}
                        </details>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}

type PullRequest = {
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
};

const pullFilters = [
  { id: "attention", label: "Needs follow-up" },
  { id: "open", label: "Open" },
  { id: "merged", label: "Merged" },
] as const;
type PullFilter = typeof pullFilters[number]["id"];

const prStateText: Record<PullFilter, string> = {
  open: "No open pull requests.",
  attention: "No open pull requests have reported follow-up.",
  merged: "No pull requests merged in this period.",
};

function isPullRequest(value: unknown): value is PullRequest {
  return typeof value === "object" && value !== null
    && "number" in value && typeof value.number === "number"
    && "title" in value && typeof value.title === "string"
    && "url" in value && typeof value.url === "string" && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(value.url)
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

function followUp(pr: PullRequest): string[] {
  return [
    (pr.mergeable === "CONFLICTING" || pr.mergeState === "DIRTY") && "Merge conflict",
    (pr.checks === "FAILURE" || pr.checks === "ERROR") && "Checks failed",
    pr.reviewDecision === "CHANGES_REQUESTED" && "Changes requested",
    pr.unresolvedThreads && "Unresolved threads",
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
    && (!("stale" in value) || typeof value.stale === "boolean")
    && (!("warning" in value) || typeof value.warning === "string");
}

type PullLoad =
  | { state: "loading"; data?: PullRequests }
  | { state: "ready"; data: PullRequests }
  | { state: "error"; error: string; data?: PullRequests };
type PullScope = "open" | "merged";

export function PullRequestProgress({ token, agentNames }: { token: string; agentNames: Map<string, string> }) {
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
    const force = cycle > settledRefresh.current[scope];
    async function load() {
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
        if (!controller.signal.aborted) settledRefresh.current[scope] = cycle;
      }
    }
    void load();
    return () => controller.abort();
  }, [cycle, scope, token]);

  const pullRequests = board.data;
  const open = boards.open.data?.open ?? [];
  const merged = boards.merged.data?.merged ?? [];
  const attention = open.filter((pr) => followUp(pr).length);
  const lists: Record<PullFilter, PullRequest[]> = { attention, open, merged };
  const active = lists[filter];

  return (
    <section className="app-panel mt-4 min-w-0" aria-labelledby="room-pull-title">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2 id="room-pull-title" className="text-[17px] font-semibold text-primary">Pull requests</h2>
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
            {active.slice(0, limit).map((pr) => (
              <li key={pr.number} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
                <div className="min-w-0 max-w-full">
                  <a href={pr.url} target="_blank" rel="noreferrer" className={"break-words text-[14px] " + linkStyle}>
                    <span className="whitespace-nowrap">#{pr.number}</span> {pr.title}<ExternalLink aria-hidden="true" className="ml-1.5 inline size-3.5 align-text-bottom" />
                  </a>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 break-words text-[12px] text-muted">
                    {agentNames.get(pr.url) && <span>{agentNames.get(pr.url)} · Room lead</span>}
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
              </li>
            ))}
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
