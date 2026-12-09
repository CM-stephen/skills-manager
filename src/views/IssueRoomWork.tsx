import { CalendarDays, ExternalLink, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

export type WorkItem = {
  url: string;
  label: string;
  owner: string | null;
  state: "queued" | "working" | "review" | "waiting" | "done";
  pr?: string;
  detail?: string;
  reviewer?: string;
  pickupRequestedBy?: string;
  audit?: { commit: string; status: "ready" | "running" | "passed" | "changes" | "blocked" | "fixing" };
  openPrRequested?: "sent" | "delivered";
  pullReviewStatus?: "ci" | "running" | "outdated" | "recheck" | "changes" | "blocked" | "approved" | "unverified";
  githubReview?: { decision: string | null; requested: string[]; count: number; mergeState: string | null; awaitingReReview?: boolean;
    checks: string | null; head: string; draft: boolean; queuedForMerge: boolean; unresolved: boolean;
    coworkerFeedback: boolean; feedbackId?: string; feedbackRecipient?: string };
  runNotice?: { label: "Usage capped" | "Timed out" | "No recent activity" | "Runtime blocked"; detail: string };
  blocker?: string;
  reviewFix?: { status: "running" | "failed" | "done" | "reviewing" | "review_blocked" | "changes_requested" | "approved" | "publishing";
    error?: string; commit?: string; actor: string; reviewer?: string;
    started?: boolean; activity?: import("./IssueRoomTickets").ThreadPhase };
};

type Decision = { seq: number; from: string; text: string; timestamp: string };

const dismissalStorage = "skills-manager.issue-room.dismissed-questions.";

function readDismissedQuestions(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function decisionKey({ seq, timestamp }: Decision) {
  return seq + ":" + timestamp;
}

const externalLink = "font-medium text-emerald-700 underline decoration-current/40 underline-offset-2 hover:decoration-current dark:text-emerald-300";
function SectionTitle({ label, count }: { label: string; count: number }) {
  return <h2 className="flex items-baseline gap-2 text-[14px] font-semibold text-primary">
    {label}<span className="tabular-nums text-[12px] font-normal text-muted">{count}</span>
  </h2>;
}

function ShortLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer" className={externalLink}>{children}<ExternalLink aria-hidden="true" className="ml-1 inline size-3 align-text-bottom" /></a>;
}

type Suggestion = { number: number; url: string; title: string; priority: string; week: string; assignees?: string[] };
type SuggestionResult = { project: string | null; fallback?: boolean; issues: Suggestion[] };

export function SuggestedWork({ token, issueUrl, queue, agents, onAssignIssue }: {
  token: string;
  issueUrl: string;
  queue: WorkItem[];
  agents: Array<{ actor: string; name: string }>;
  onAssignIssue: (url: string, actor: string) => Promise<void>;
}) {
  const [result, setResult] = useState<SuggestionResult>();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [includeUnassigned, setIncludeUnassigned] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, setPending] = useState<string>();
  const [queueError, setQueueError] = useState<string>();
  const [selectedAgent, setSelectedAgent] = useState("");
  const actor = agents.some((agent) => agent.actor === selectedAgent) ? selectedAgent : agents[0]?.actor ?? "";
  const [failedAssignment, setFailedAssignment] = useState(0);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    async function refresh() {
      try {
        const params = new URLSearchParams({ q: search, unassigned: includeUnassigned ? "1" : "0" });
        const response = await fetch("/api/room/suggestions?" + params, {
          headers: { Authorization: "Bearer " + token },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("GitHub suggestions are unavailable.");
        const update: SuggestionResult = await response.json();
        if (active) {
          setResult(update);
          setLoadFailed(false);
        }
      } catch {
        if (active) setLoadFailed(true);
      }
    }
    void refresh();
    return () => {
      active = false;
      controller.abort();
    };
  }, [token, issueUrl, search, includeUnassigned, failedAssignment]);

  const queued = new Set(queue.map(({ url }) => url.toLowerCase()));
  const issues = result?.issues.filter(({ url }) => !queued.has(url.toLowerCase())) ?? [];

  async function add(url: string) {
    if (!actor || pending) return;
    setQueueError(undefined);
    setPending(url);
    try {
      await onAssignIssue(url, actor);
    } catch (error) {
      setQueueError(error instanceof Error ? error.message : "Couldn’t start the issue chat.");
      setFailedAssignment((count) => count + 1);
    } finally {
      setPending(undefined);
    }
  }

  return <section className="mt-3" aria-label="Suggested issues">
    <form className="mb-3 space-y-2" onSubmit={(event) => { event.preventDefault(); if (query.trim() !== search) { setResult(undefined); setSearch(query.trim()); } }}>
      <div className="flex flex-wrap gap-1.5">
        <input value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search GitHub issues" placeholder="Title or issue number" maxLength={100}
          className="app-input min-h-10 min-w-0 flex-1 sm:min-h-8" />
        <button type="submit" className="app-button-secondary min-h-10 sm:min-h-8">Search</button>
      </div>
      <label className="flex items-center gap-1.5 text-[12px] text-secondary"><input type="checkbox" checked={includeUnassigned}
        onChange={(event) => setIncludeUnassigned(event.target.checked)} /> Include unassigned in search</label>
    </form>
    <h3 className="text-[12px] font-semibold text-secondary">{search ? "Search results" : "Suggested next"}</h3>
    {issues.length > 0 && <label className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-secondary">Assign to
      <select className="app-input min-h-10 min-w-0 flex-1 sm:min-h-8" value={actor} disabled={pending !== undefined || !agents.length}
        onChange={(event) => setSelectedAgent(event.target.value)}>
        {!agents.length && <option value="">Connect an agent</option>}
        {agents.map((agent) => <option key={agent.actor} value={agent.actor}>{agent.name}</option>)}
      </select>
    </label>}
    {result?.fallback && <p className="mt-1 text-[12px] text-muted">Sorted by stated priority. Project status is unavailable.</p>}
    {loadFailed ? <p className="mt-1 text-[12px] text-muted" role="status">GitHub suggestions are unavailable. Refresh tickets to retry.</p>
      : !result ? <p className="mt-1 text-[12px] text-muted" role="status">Checking GitHub for ready issues…</p>
      : issues.length === 0 ? <p className="mt-1 text-[12px] text-muted">{result.project ? "No eligible issues on " + result.project + "." : "No matching issues found."}</p> : null}
    {issues.length > 0 && <ul className="mt-1 divide-y divide-border-subtle">
      {issues.map(({ number, url, title, priority, week, assignees }) => <li key={url} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
        <div className="min-w-0 grow basis-52 break-words">
          <p className="text-[13px] leading-5"><ShortLink href={url}>{title}</ShortLink></p>
          <p className="mt-0.5 text-[12px] text-muted">{["#" + number, priority, assignees?.length === 0 ? "Unassigned" : "", week].filter(Boolean).join(" · ")}</p>
        </div>
        <button type="button" className="app-button-secondary min-h-11 shrink-0 sm:min-h-9" aria-label={"Start chat for issue #" + number} disabled={pending !== undefined || !actor}
          onClick={() => void add(url)}>{pending === url ? "Starting…" : "Start chat"}</button>
      </li>)}
    </ul>}
    {queueError && <p className="mt-1 text-[12px] text-amber-800 dark:text-amber-300" role="alert">{queueError}</p>}
  </section>;
}

function DecisionReply({ seq, name, onSuggest, onSend, onOpen }: {
  seq: number;
  name: string;
  onSuggest: (seq: number) => Promise<string>;
  onSend: (seq: number, text: string, id: string) => Promise<void>;
  onOpen: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState<"drafting" | "sending" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const messageId = useRef<string | null>(null);

  async function suggest() {
    setBusy("drafting");
    setError(null);
    try {
      setDraft(await onSuggest(seq));
    } catch {
      setError("Couldn’t draft a reply. Try again or write your own.");
    } finally {
      setBusy(null);
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !draft?.trim()) return;
    setBusy("sending");
    setError(null);
    messageId.current ??= crypto.randomUUID();
    try {
      await onSend(seq, draft.trim(), messageId.current);
    } catch {
      setError("Couldn’t send the reply. Try again.");
      setBusy(null);
    }
  }

  return <div className="mt-2">
    {draft === null ? <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="app-button-secondary min-h-11 gap-1.5 sm:min-h-9"
        disabled={busy !== null} onClick={() => void suggest()}>
        <Sparkles aria-hidden="true" className="size-3.5" />
        {busy === "drafting" ? "Drafting…" : "Suggest reply"}
      </button>
      <button type="button" className="app-button-secondary min-h-11 sm:min-h-9" disabled={busy !== null}
        onClick={() => { setDraft(""); setError(null); }}>Write reply</button>
      <button type="button" className="min-h-11 px-1 text-[13px] text-secondary hover:text-primary focus-visible:ring-2 focus-visible:ring-accent sm:min-h-9"
        onClick={onOpen}>Open in Chat</button>
    </div> : <form className="max-w-[72ch]" onSubmit={(event) => void send(event)}>
      <label htmlFor={"decision-reply-" + seq} className="text-[12px] font-medium text-secondary">Reply to {name}</label>
      <textarea id={"decision-reply-" + seq} className="app-input mt-1 block min-h-24 w-full resize-y text-[14px] leading-5"
        autoFocus rows={3} maxLength={4000} value={draft} disabled={busy !== null}
        onChange={(event) => {
          setDraft(event.target.value);
          messageId.current = null;
          setError(null);
        }} />
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="submit" className="app-button-primary min-h-11 sm:min-h-9" disabled={busy !== null || !draft.trim()}>
          {busy === "sending" ? "Sending…" : "Send reply"}
        </button>
        <button type="button" className="app-button-secondary min-h-11 sm:min-h-9" disabled={busy !== null}
          onClick={() => { setDraft(null); setError(null); messageId.current = null; }}>Cancel</button>
      </div>
    </form>}
    {busy === "drafting" && <span className="sr-only" role="status">Drafting a reply</span>}
    {error && <p className="mt-1 text-[12px] text-amber-800 dark:text-amber-300" role="alert">{error}</p>}
  </div>;
}
export function IssueRoomWork({ queue, decisions, names, onReply, queueControls, onManageAgents, scrum, issueUrl, onSuggestReply, onSendReply, renderQuestion, pushApprovals, pushApprovalCount = 0, completedThreads, completedThreadCount = 0 }: {
  queue: WorkItem[];
  issueUrl: string;
  decisions: Decision[];
  names: Record<string, string>;
  onReply: (seq: number) => void;
  onSuggestReply: (seq: number) => Promise<string>;
  onSendReply: (seq: number, text: string, id: string) => Promise<void>;
  renderQuestion: (text: string) => ReactNode;
  queueControls: ReactNode;
  pushApprovals?: ReactNode;
  pushApprovalCount?: number;
  completedThreads?: ReactNode;
  completedThreadCount?: number;
  onManageAgents: () => void;
  scrum: ReactNode;
}) {
  const [showRecap, setShowRecap] = useState(false);
  const dismissalsKey = dismissalStorage + issueUrl.toLowerCase();
  const [dismissed, setDismissed] = useState(() => readDismissedQuestions(dismissalsKey));
  const activeQuestions = decisions.filter((question) => !dismissed.includes(decisionKey(question)));
  const dismissedQuestions = decisions.filter((question) => dismissed.includes(decisionKey(question)));

  function setQuestionDismissed(question: Decision, hide: boolean) {
    const key = decisionKey(question);
    const next = dismissed.filter((item) => item !== key);
    if (hide) next.push(key);
    setDismissed(next);
    try {
      localStorage.setItem(dismissalsKey, JSON.stringify(next));
    } catch {
      // The inbox still works if storage is unavailable.
    }
  }
  const recap = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!showRecap) return;
    recap.current?.focus({ preventScroll: true });
    recap.current?.scrollIntoView({ block: "start" });
  }, [showRecap]);
  return <div>
    <div className="grid min-w-0 gap-3">
      <section className="app-panel min-w-0 divide-y divide-border-subtle px-4 sm:px-5" aria-label="Work overview">
        <div className="py-3">
          <SectionTitle label="Needs you" count={activeQuestions.length + pushApprovalCount + completedThreadCount} />
          {completedThreads}
          {pushApprovals}
          {activeQuestions.length === 0 ? (pushApprovalCount + completedThreadCount === 0 && <p className="mt-1 text-[13px] text-muted">No requests awaiting your reply.</p>) : (
            <ul className="mt-2 divide-y divide-border-subtle">
              {activeQuestions.map((question) => (
                <li key={question.seq} id={"room-decision-" + question.seq} tabIndex={-1} className="min-w-0 py-3 first:pt-0">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[12px] font-medium text-amber-800 dark:text-amber-300">{names[question.from] ?? question.from} asked</p>
                    <button type="button" className="min-h-11 rounded-md px-2 text-[12px] text-muted hover:text-primary focus-visible:ring-2 focus-visible:ring-accent sm:min-h-8"
                      onClick={() => setQuestionDismissed(question, true)}>Dismiss</button>
                  </div>
                  <div className="mt-0.5 max-w-[76ch] break-words text-[13px] leading-5 text-secondary">{renderQuestion(question.text)}</div>
                  <DecisionReply seq={question.seq} name={names[question.from] ?? question.from} onSuggest={onSuggestReply} onSend={onSendReply} onOpen={() => onReply(question.seq)} />
                </li>
              ))}
            </ul>
          )}
          {dismissedQuestions.length > 0 && (
            <details className="mt-2">
              <summary className="min-h-11 cursor-pointer py-2 text-[12px] text-secondary sm:min-h-8">Dismissed ({dismissedQuestions.length})</summary>
              <ul className="divide-y divide-border-subtle">
                {dismissedQuestions.map((question) => (
                  <li key={question.seq} className="flex items-start justify-between gap-2 py-2">
                    <p className="line-clamp-2 min-w-0 break-words text-[12px] text-muted">
                      {names[question.from] ?? question.from} · {question.text}
                    </p>
                    <button type="button" className="app-button-secondary min-h-11 shrink-0 sm:min-h-8"
                      onClick={() => setQuestionDismissed(question, false)}>Restore</button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </section>
      <aside className="app-panel min-w-0 self-start divide-y divide-border-subtle px-4" aria-label="Room management">
        <button type="button" aria-expanded={showRecap} aria-controls="room-daily-recap" className="flex min-h-11 w-full items-center gap-2 text-[13px] font-medium text-primary hover:text-accent-light" onClick={() => setShowRecap((open) => !open)}>
          <CalendarDays aria-hidden="true" className="size-4 text-muted" /> Daily recap
        </button>
        <details className="py-2">
          <summary className="cursor-pointer py-1 text-[13px] font-medium text-primary">Manage queue <span className="ml-1 text-[12px] font-normal text-muted">{queue.filter(({ state }) => state === "queued").length} unclaimed</span></summary>
          <div className="mt-2">{queueControls}</div>
        </details>
        <button type="button" className="flex min-h-11 w-full items-center text-left text-[13px] font-medium text-primary hover:text-accent-light" onClick={onManageAgents}>Manage agents</button>
      </aside>
    </div>
    <section id="room-daily-recap" ref={recap} tabIndex={-1} hidden={!showRecap} aria-label="Daily recap" className="app-panel mt-4 scroll-mt-40">
      {showRecap && scrum}
    </section>
  </div>;
}
