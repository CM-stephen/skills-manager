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
};

type Decision = { seq: number; from: string; text: string };

const externalLink = "font-medium text-emerald-700 underline decoration-current/40 underline-offset-2 hover:decoration-current dark:text-emerald-300";
const workGroups = [
  { label: "In progress", states: ["working"], empty: "No issues in progress." },
  { label: "Waiting on others", states: ["review", "waiting"], empty: "No issues waiting for a review or dependency." },
] as const;

function SectionTitle({ label, count }: { label: string; count: number }) {
  return <h2 className="flex items-baseline gap-2 text-[14px] font-semibold text-primary">
    {label}<span className="tabular-nums text-[12px] font-normal text-muted">{count}</span>
  </h2>;
}

function ShortLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer" className={externalLink}>{children}<ExternalLink aria-hidden="true" className="ml-1 inline size-3 align-text-bottom" /></a>;
}

type Suggestion = { number: number; url: string; title: string; priority: string; week: string };
type SuggestionResult = { project: string | null; issues: Suggestion[] };

function SuggestedWork({ token, issueUrl, queue, onQueueIssue }: {
  token: string;
  issueUrl: string;
  queue: WorkItem[];
  onQueueIssue: (url: string) => Promise<void>;
}) {
  const [result, setResult] = useState<SuggestionResult>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, setPending] = useState<string>();
  const [queueError, setQueueError] = useState<string>();
  const queueKey = JSON.stringify(queue.map(({ url }) => url));
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch("/api/room/suggestions", {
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
    const timer = setInterval(() => void refresh(), 60000);
    return () => {
      active = false;
      controller.abort();
      clearInterval(timer);
    };
  }, [token, issueUrl, queueKey]);

  const queued = new Set(queue.map(({ url }) => url.toLowerCase()));
  const issues = result?.issues.filter(({ url }) => !queued.has(url.toLowerCase())) ?? [];
  if (!loadFailed && result?.project === null) return null;

  async function add(url: string) {
    setQueueError(undefined);
    setPending(url);
    try {
      await onQueueIssue(url);
    } catch {
      setQueueError("Couldn’t add the issue. Try again.");
    } finally {
      setPending(undefined);
    }
  }

  return <section className="mt-3" aria-label="Suggested issues">
    <h3 className="text-[12px] font-semibold text-secondary">Suggested next</h3>
    {loadFailed ? <p className="mt-1 text-[12px] text-muted" role="status">GitHub suggestions are unavailable. Retrying shortly.</p>
      : !result ? <p className="mt-1 text-[12px] text-muted" role="status">Checking GitHub for ready issues…</p>
      : issues.length === 0 ? <p className="mt-1 text-[12px] text-muted">No eligible issues on {result.project}.</p> : null}
    {issues.length > 0 && <ul className="mt-1 divide-y divide-border-subtle">
      {issues.map(({ number, url, title, priority, week }) => <li key={url} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
        <div className="min-w-0 grow basis-52 break-words">
          <p className="text-[13px] leading-5"><ShortLink href={url}>{title}</ShortLink></p>
          <p className="mt-0.5 text-[12px] text-muted">{["#" + number, priority, week].filter(Boolean).join(" · ")}</p>
        </div>
        <button type="button" className="app-button-secondary min-h-11 shrink-0 sm:min-h-9" aria-label={"Queue issue #" + number} disabled={pending !== undefined}
          onClick={() => void add(url)}>{pending === url ? "Adding…" : "Queue issue"}</button>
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
export function IssueRoomWork({ queue, decisions, names, titles, onReply, queueControls, agentSettings, scrum, token, issueUrl, onQueueIssue, onSuggestReply, onSendReply, renderQuestion }: {
  queue: WorkItem[];
  token: string;
  issueUrl: string;
  onQueueIssue: (url: string) => Promise<void>;
  decisions: Decision[];
  names: Record<string, string>;
  titles: Record<string, string>;
  onReply: (seq: number) => void;
  onSuggestReply: (seq: number) => Promise<string>;
  onSendReply: (seq: number, text: string, id: string) => Promise<void>;
  renderQuestion: (text: string) => ReactNode;
  queueControls: ReactNode;
  agentSettings: ReactNode;
  scrum: ReactNode;
}) {
  const [showRecap, setShowRecap] = useState(false);
  const recap = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!showRecap) return;
    recap.current?.focus({ preventScroll: true });
    recap.current?.scrollIntoView({ block: "start" });
  }, [showRecap]);
  return <div className="mt-4">
    <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_248px]">
      <section className="app-panel min-w-0 divide-y divide-border-subtle px-4 sm:px-5" aria-label="Work overview">
        <div className="py-3">
          <SectionTitle label="Needs you" count={decisions.length} />
          {decisions.length === 0 ? <p className="mt-1 text-[13px] text-muted">No agent questions awaiting your reply.</p> : (
            <ul className="mt-2 divide-y divide-border-subtle">
              {decisions.map(({ seq, from, text }) => (
                <li key={seq} className="min-w-0 py-3 first:pt-0">
                  <p className="text-[12px] font-medium text-amber-800 dark:text-amber-300">{names[from] ?? from} asked</p>
                  <div className="mt-0.5 max-w-[76ch] break-words text-[13px] leading-5 text-secondary">{renderQuestion(text)}</div>
                  <DecisionReply seq={seq} name={names[from] ?? from} onSuggest={onSuggestReply} onSend={onSendReply} onOpen={() => onReply(seq)} />
                </li>
              ))}
            </ul>
          )}
        </div>
        {workGroups.map(({ label, states, empty }) => {
          const items = queue.filter(({ state }) => states.some((entry) => entry === state));
          return <div key={label} className="py-3">
            <SectionTitle label={label} count={items.length} />
            {items.length === 0 ? <>
              <p className="mt-1 text-[13px] text-muted">{empty}</p>
              {label === "In progress" && <SuggestedWork key={issueUrl} token={token} issueUrl={issueUrl} queue={queue} onQueueIssue={onQueueIssue} />}
            </> : (
              <ul className="mt-2 divide-y divide-border-subtle">
                {items.map((item) => (
                  <li key={item.url} className="grid gap-1 py-2.5 first:pt-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-4">
                    <div className="min-w-0">
                      <p className="break-words text-[13px] font-medium text-primary">
                        <ShortLink href={item.url}>{titles[item.url.toLowerCase()] ?? "Issue " + item.label.split(" ").at(-1)}</ShortLink>
                      </p>
                      <p className="mt-0.5 text-[12px] text-secondary">
                        {item.label.split(" ").at(-1)}{item.owner && " · " + (names[item.owner] ?? item.owner)}
                      </p>
                      {item.detail && <p className="mt-0.5 line-clamp-2 max-w-[72ch] break-words text-[13px] leading-5 text-muted">{item.detail}</p>}
                    </div>
                    <div className="flex flex-wrap items-start gap-x-3 gap-y-1 text-[12px] text-secondary sm:justify-end">
                      {item.state === "review" && <span>{item.reviewer ? "Peer reviewer: " + (names[item.reviewer] ?? item.reviewer) : "In review"}</span>}
                      {item.state === "waiting" && <span className="text-amber-800 dark:text-amber-300">Blocked</span>}
                      {item.pr && <ShortLink href={item.pr}>PR #{item.pr.split("/").at(-1)}</ShortLink>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>;
        })}
      </section>
      <aside className="app-panel min-w-0 self-start divide-y divide-border-subtle px-4" aria-label="Room management">
        <button type="button" aria-expanded={showRecap} aria-controls="room-daily-recap" className="flex min-h-11 w-full items-center gap-2 text-[13px] font-medium text-primary hover:text-accent-light" onClick={() => setShowRecap((open) => !open)}>
          <CalendarDays aria-hidden="true" className="size-4 text-muted" /> Daily recap
        </button>
        <details className="py-2">
          <summary className="cursor-pointer py-1 text-[13px] font-medium text-primary">Manage queue <span className="ml-1 text-[12px] font-normal text-muted">{queue.filter(({ state }) => state === "queued").length} unclaimed</span></summary>
          <div className="mt-2">{queueControls}</div>
        </details>
        <details className="py-2">
          <summary className="cursor-pointer py-1 text-[13px] font-medium text-primary">Manage agents</summary>
          <div className="mt-2">{agentSettings}</div>
        </details>
      </aside>
    </div>
    <section id="room-daily-recap" ref={recap} tabIndex={-1} hidden={!showRecap} aria-label="Daily recap" className="app-panel mt-4 scroll-mt-40">
      {showRecap && scrum}
    </section>
  </div>;
}
