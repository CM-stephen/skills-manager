import { Children, memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Copy, ExternalLink, Plus, Reply, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { useRoomChime } from "../hooks/useRoomChime";
import { mentionedRoomRecipient, unknownRoomMention, type RoomRecipient } from "../lib/issueRoomRouting";
import { inspectableReference } from "../lib/issueRoomReference";
import { messagesForTicketThread, ticketStatus } from "../lib/issueRoomTicket";
import { auditStatus, githubReviewStatus, IssueRoomTickets, threadPhases, ticketNextAction, ticketReviewNeedsAction, ticketReviewStatus, waitingForCoworker, type ThreadPhase } from "./IssueRoomTickets";
import { IssueRoomTicketAction } from "./IssueRoomTicketAction";
import { IssueRoomAgentPicker } from "./IssueRoomAgentPicker";
import { RoomInspector, RoomQuickJump, type RoomJump } from "./IssueRoomTools";
import { formatAgentMessage } from "../lib/issueRoomMessage";
import { recapBullets } from "../lib/issueRoomRecap";
import { ScrumProgress, type RoomActivity } from "./IssueRoomProgress";
import { IssueRoomWork, SuggestedWork, type WorkItem } from "./IssueRoomWork";

type State = "offline" | "working" | "waiting" | "review" | "done";
type Activity = ThreadPhase;
type Participant = {
  actor: string;
  name?: string;
  provider?: "codex" | "claude" | null;
  state: State;
  parent?: string;
  task?: string;
  connection?: "connected" | "waiting" | "offline";
  activity?: Activity;
};
type Message = { seq: number; from: string; to: RoomRecipient; kind: "message" | "question" | "review" | "result"; state?: WorkItem["state"]; text: string; timestamp: string; fetchedBy?: string[]; replyTo?: number; issueUrl?: string; thread?: "review"; delivery?: "steer"; steered?: boolean };
type Room = {
  issue: { url: string; label: string; kind: string } | null;
  roster: Participant[];
  messages: Message[];
  invites?: Record<string, string>;
  reconnectPrompts?: Record<string, string>;
  managedConnections?: boolean;
  managedSessions?: Record<string, { provider: "claude" | "codex"; failure?: string }>;
  queue?: WorkItem[];
  issueTitles?: Record<string, string>;
  githubAssignees?: Record<string, string[]>;
  activity?: RoomActivity[];
  steeringAvailable?: boolean;
  githubTicketActions?: boolean;
  ticketThreads?: boolean;
  ticketActions?: boolean;
  scrumPulls?: { openedToday: number; mergedToday: number; open: number };
  reviewThreads?: { actor: string; issueUrl: string; status: "running" | "done" | "failed"; activity?: ThreadPhase; closed?: boolean; started?: boolean; error?: string }[];
  workThreadActivity?: Record<string, { issueUrl: string; phase: ThreadPhase }>;
  agentThreadCounts?: Record<string, { total: number; active: number }>;
  askToPush?: boolean;
  pushRequests?: { id: string; actor: string; url: string; pr?: string; branch: string; commit: string; status: string }[];
};

const initialMessageCount = 30;
const messagePageSize = 30;

const defaultNames: Record<string, string> = { you: "You", codex: "Codex", claude: "Claude", all: "Everyone" };
const activityLabels = {
  idle: { label: "Idle", dot: "bg-zinc-500" },
  thinking: { label: "Thinking", dot: "bg-sky-500" },
  working: { label: "Working", dot: "bg-accent-light" },
  coding: { label: "Coding", dot: "bg-accent-light" },
  testing: { label: "Testing", dot: "bg-violet-500" },
  reviewing: { label: "Reviewing", dot: "bg-sky-500" },
  blocked: { label: "Blocked", dot: "bg-amber-500" },
  offline: { label: "Offline", dot: "bg-zinc-500" },
  connecting: { label: "Connecting", dot: "bg-zinc-500" },
  unknown: { label: "Connected", dot: "bg-zinc-500" },
};
const queueStatus: Record<WorkItem["state"], string> = {
  queued: "Unclaimed",
  working: "In progress",
  review: "In review",
  waiting: "Blocked",
  done: "Done",
};

function AgentActivity({ agent }: { agent: Participant }) {
  const key = agent.connection === "offline" ? "offline"
    : agent.activity ?? (agent.connection === "waiting" ? "connecting" : "unknown");
  const { label, dot } = activityLabels[key];
  return <span title={key === "unknown" ? "The listener is connected. Claude has not reported turn activity." : undefined} className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-secondary">
    <span aria-hidden="true" className={"size-1.5 rounded-full " + dot} />{label}
  </span>;
}

function AgentPullRequest({ url }: { url: string }) {
  return <a href={url} target="_blank" rel="noreferrer" className={messageLinkStyle}>PR #{url.split("/").at(-1)}</a>;
}

async function requestRoom<T>(token: string, data?: Record<string, unknown>) {
  const response = await fetch("/api/room", {
    method: data ? "POST" : "GET",
    headers: { Authorization: "Bearer " + token, ...(data ? { "Content-Type": "application/json" } : {}) },
    body: data ? JSON.stringify(data) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not reach the local room.");
  return result as T;
}

function readRoomDraft(key: string) {
  try { return localStorage.getItem(key) ?? ""; }
  catch { return ""; }
}

function timeLabel(timestamp: string) {
  return new Date(timestamp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

const messageLinkStyle = "font-medium text-emerald-700 underline decoration-current/40 underline-offset-2 hover:decoration-current dark:text-emerald-300";

function mentionStyle(provider: Participant["provider"]) {
  return provider === "claude"
    ? "font-semibold text-violet-700 dark:text-violet-300"
    : "font-semibold text-sky-700 dark:text-sky-300";
}

const MessageText = memo(function MessageText({ text, issueUrl, agents, onInspect }: { text: string; issueUrl: string; agents: Participant[]; onInspect?: (event: MouseEvent<HTMLAnchorElement>, url: string) => void }) {
  const repo = issueUrl.replace(/\/(?:issues|pull)\/\d+$/, "");
  function decorate(children: ReactNode) {
    return Children.map(children, (child) => {
      if (typeof child !== "string") return child;
      const references = /(?<![\w/])(?:(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/[1-9]\d*(?:[/?#][^\s<>()[\]]*)?)|(?:(PR|pull request|issue)\s*#?\s*([1-9]\d*)|([\w.-]+\/[\w.-]+)#([1-9]\d*)|#([1-9]\d*))\b)|(?<![\w@/])@([a-z][a-z0-9-]*)(?![\w-])/gi;
      const parts: ReactNode[] = [];
      let end = 0;
      for (const match of child.matchAll(references)) {
        const [reference, url, type, typedNumber, namedRepo, crossNumber, bareNumber, handle] = match;
        parts.push(child.slice(end, match.index));
        if (handle) {
          const agent = agents.find(({ actor }) => actor === handle.toLowerCase());
          parts.push(agent ? <span key={match.index} className={mentionStyle(agent.provider)}>{reference}</span> : reference);
        } else {
          const cleanUrl = url?.replace(/[.,;:!?]+$/, "");
          const href = cleanUrl ?? (namedRepo ? "https://github.com/" + namedRepo : repo)
            + (type && type.toLowerCase() !== "issue" ? "/pull/" : "/issues/")
            + (typedNumber ?? crossNumber ?? bareNumber);
          const label = cleanUrl?.replace(/^https:\/\/github\.com\//i, "").replace(/\/(?:issues|pull)\//, " #") ?? reference;
          parts.push(
            <a key={match.index} href={href} target="_blank" rel="noreferrer" className={messageLinkStyle} onClick={(event) => onInspect?.(event, href)}>{label}</a>,
            cleanUrl ? reference.slice(cleanUrl.length) : "",
          );
        }
        end = match.index + reference.length;
      }
      parts.push(child.slice(end));
      return <>{parts}</>;
    });
  }
  return (
    <div className="mt-1.5 max-w-[76ch] space-y-2 break-words text-[13px] leading-5 text-secondary">
      <ReactMarkdown
        disallowedElements={["img", "table", "thead", "tbody", "th", "td", "tr"]}
        unwrapDisallowed
        components={{
          a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noreferrer" className={messageLinkStyle} onClick={(event) => onInspect?.(event, href)}>{children}</a> : <>{children}</>,
          p: ({ children }) => <p className="whitespace-pre-wrap">{decorate(children)}</p>,
          ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5">{children}</ol>,
          li: ({ children }) => <li className="space-y-1 whitespace-pre-wrap">{decorate(children)}</li>,
          strong: ({ children }) => <strong className="font-semibold text-primary">{decorate(children)}</strong>,
          em: ({ children }) => <em>{decorate(children)}</em>,
          h1: ({ children }) => <p className="font-semibold text-primary">{decorate(children)}</p>,
          h2: ({ children }) => <p className="font-semibold text-primary">{decorate(children)}</p>,
          h3: ({ children }) => <p className="font-semibold text-primary">{decorate(children)}</p>,
          code: ({ children }) => <code className="rounded-md bg-surface-hover px-1 py-0.5 font-mono text-[12px]">{children}</code>,
          pre: ({ children }) => <pre className="overflow-x-auto rounded-lg bg-surface-hover p-2.5">{children}</pre>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});

function ReplyPreview({ source, name }: { source: Message; name: string }) {
  const firstLine = (source.from === "you" ? source.text : formatAgentMessage(source.text)).trim().split(/\r?\n/, 1)[0];
  const preview = firstLine
    .replace(/^(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, "")
    .replace(/\[([^\]]+)\]\([^)\s]+(?:\s+"[^"]*")?\)/g, "$1")
    .replace(/(\*{1,3}|_{1,3}|~{2})(.+?)\1/g, "$2")
    .replace(/(\x60+)(.+?)\1/g, "$2");
  return (
    <span className="flex min-w-0 items-center gap-2 text-left text-[12px]">
      <Reply aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
      <span className="max-w-[50%] shrink-0 truncate font-medium text-secondary">{name}</span>
      <span className="min-w-0 truncate text-muted">{preview}</span>
    </span>
  );
}

function WorkQueue({ items, names, agents, onAdd, onRelease, onRemove }: {
  items: WorkItem[];
  names: Record<string, string>;
  agents: Array<{ actor: string; name: string }>;
  onAdd: (url: string, actor: string) => Promise<void>;
  onRelease: (url: string) => Promise<void>;
  onRemove: (url: string) => Promise<void>;
}) {
  const [url, setUrl] = useState("");
  const [selectedAgent, setSelectedAgent] = useState("");
  const actor = agents.some((agent) => agent.actor === selectedAgent) ? selectedAgent : agents[0]?.actor ?? "";
  const [adding, setAdding] = useState(false);
  const [releasing, setReleasing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function addIssue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (adding || !url.trim() || !actor) return;
    setAdding(true);
    setError(null);
    try {
      await onAdd(url.trim(), actor);
      setUrl("");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not add the issue.");
    } finally {
      setAdding(false);
    }
  }

  async function releaseIssue(url: string, remove = false) {
    if (releasing) return;
    setReleasing(url);
    setError(null);
    try {
      await (remove ? onRemove(url) : onRelease(url));
    } catch (error) {
      setError(error instanceof Error ? error.message : remove ? "Could not remove the issue." : "Could not return the issue.");
    } finally {
      setReleasing(null);
    }
  }

  return (
    <section className="app-panel min-w-0 p-4" aria-labelledby="room-queue-heading">
      <h2 id="room-queue-heading" className="text-[14px] font-semibold text-primary">Work queue</h2>
      {items.length === 0 ? (
        <p className="mt-2 text-[13px] text-muted">No issues queued.</p>
      ) : (
        <ul className="mt-1 max-h-64 divide-y divide-border-subtle overflow-y-auto [scrollbar-width:thin]" aria-label="Queued issues">
          {items.map(({ url, label, owner, state, pr, detail, reviewer }) => (
            <li key={url} className="py-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                <a href={url} target="_blank" rel="noreferrer" className={"min-w-0 break-words text-[13px] " + messageLinkStyle}>{label}</a>
                <span className={"text-[12px] " + (state === "waiting" ? "text-amber-800 dark:text-amber-300" : "text-muted")}>{queueStatus[state]}</span>
              </div>
              {(owner || pr) && (
                <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[12px]">
                  {owner && <span className="break-words font-medium text-secondary">{names[owner] ?? "@" + owner}</span>}
                  {pr && <a href={pr} target="_blank" rel="noreferrer" className={messageLinkStyle}>{pr.replace(/^.*\/pull\/(\d+).*$/, "PR #$1")}</a>}
                </div>
              )}
              {reviewer && <p className="mt-1 break-words text-[12px] text-muted">Review by {names[reviewer] ?? "@" + reviewer}</p>}
              {detail && <p className="mt-1 break-words text-[12px] leading-4 text-muted">{detail}</p>}
              {owner && (state === "working" || state === "waiting") && (
                <button type="button" className="min-h-11 w-full text-left text-[12px] text-muted hover:text-primary hover:underline sm:min-h-8"
                  aria-label={"Return " + label + " to queue"} disabled={Boolean(releasing)}
                  onClick={() => void releaseIssue(url)}>
                  {releasing === url ? "Returning…" : "Return to queue"}
                </button>
              )}
              {!owner && state === "queued" && <button type="button" className="min-h-11 text-left text-[12px] text-muted hover:text-primary hover:underline sm:min-h-8"
                aria-label={"Remove " + label + " from room"} disabled={Boolean(releasing)}
                onClick={() => void releaseIssue(url, true)}>
                {releasing === url ? "Removing…" : "Remove from room"}
              </button>}
            </li>
          ))}
        </ul>
      )}
      <details className="mt-2 border-t border-border-subtle pt-2">
        <summary className="min-h-11 cursor-pointer py-3 text-[13px] font-medium text-primary sm:min-h-8 sm:py-1.5">Start from an issue link</summary>
        <form onSubmit={addIssue} className="mt-1 space-y-2">
          <label htmlFor="room-queue-url" className="block text-[12px] text-muted">GitHub issue link</label>
          <input id="room-queue-url" type="url" required className="app-input w-full" value={url} onChange={(event) => { setUrl(event.target.value); setError(null); }} placeholder="https://github.com/…" />
          <label className="block text-[12px] text-muted">Assign to
            <select className="app-input mt-1 w-full" value={actor} disabled={adding || !agents.length}
              onChange={(event) => setSelectedAgent(event.target.value)}>
              {!agents.length && <option value="">Connect an agent</option>}
              {agents.map((agent) => <option key={agent.actor} value={agent.actor}>{agent.name}</option>)}
            </select>
          </label>
          <button className="app-button-secondary w-full" disabled={adding || !url.trim() || !actor}>
            <Plus aria-hidden="true" className="size-4" /> {adding ? "Starting…" : "Start chat"}
          </button>
        </form>
      </details>
      {error && <p role="alert" className="mt-2 break-words text-[12px] text-red-700 dark:text-red-300">{error}</p>}
    </section>
  );
}

export function IssueRoom({ token, invites = {}, overlay }: {
  token: string;
  invites?: Record<string, string>;
  overlay?: { document: Document; collapsed: boolean };
}) {
  const [room, setRoom] = useState<Room | null>(null);
  const roomWindow = overlay?.document.defaultView ?? window;
  useRoomChime(room?.messages, roomWindow);
  const [selectedTicketUrl, setSelectedTicketUrl] = useState<string>();
  const [ticketThreadOverride, setTicketThreadOverride] = useState<"work" | "review">();
  const [reviewerOverride, setReviewerOverride] = useState<string>();
  const [pushBusy, setPushBusy] = useState<string>();
  const [pushError, setPushError] = useState<string>();
  const [ticketErrors, setTicketErrors] = useState<Record<string, string | undefined>>({});
  const [refreshError, setRefreshError] = useState<string>();
  const [closingThread, setClosingThread] = useState<string>();
  const [refreshingTickets, setRefreshingTickets] = useState(false);
  const [suggestionRefresh, setSuggestionRefresh] = useState(0);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [inspector, setInspector] = useState<string>();
  const [quickJump, setQuickJump] = useState(false);
  const [compact, setCompact] = useState(true);
  const [messageLimit, setMessageLimit] = useState(initialMessageCount);
  const [expandedMessages, setExpandedMessages] = useState<ReadonlySet<number>>(new Set());
  const [delivery, setDelivery] = useState<"queue" | "steer">("queue");
  const [issueUrl, setIssueUrl] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [caret, setCaret] = useState<number | null>(null);
  const [activeOption, setActiveOption] = useState(0);
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const [recipientOverride, setRecipient] = useState<string>();
  const [replySource, setReplySource] = useState<Message | null>(null);
  const [sending, setSending] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [chatName, setChatName] = useState("");
  const [provider, setProvider] = useState<"codex" | "claude">("codex");
  const [addingChat, setAddingChat] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [inviteText, setInviteText] = useState<string | null>(null);
  const transcript = useRef<HTMLDivElement>(null);

  const composer = useRef<HTMLTextAreaElement>(null);
  const optionList = useRef<HTMLUListElement>(null);

  const nextMessageId = useRef<string | null>(null);
  const priorCount = useRef(0);
  const earlierScroll = useRef<{ height: number; top: number } | null>(null);
  const pendingMessageFocus = useRef<number | null>(null);
  const roster = useMemo(() => (room?.roster ?? []).map((participant) => ({
    ...participant,
    name: participant.name ?? defaultNames[participant.actor] ?? participant.actor,
  })), [room?.roster]);
  const agents = useMemo(() => roster.filter(({ actor }) => actor !== "you"), [roster]);
  const queue = room?.queue ?? [];
  const latestWork = [...queue].reverse();
  const selectedTicket = overlay ? undefined : queue.find(({ url }) => url === selectedTicketUrl);
  const nextAction = selectedTicket && ticketNextAction(selectedTicket);
  const selectedGitHub = selectedTicket?.githubReview;
  const reviewingTicket = Boolean(selectedTicket && (selectedTicket.pr || selectedTicket.audit) && (ticketThreadOverride
    ? ticketThreadOverride === "review" : selectedTicket.state === "review" && !selectedTicket.reviewFix));
  const selectedReviewer = reviewingTicket ? reviewerOverride ?? selectedTicket?.reviewFix?.reviewer ?? selectedTicket?.reviewer : undefined;
  const tickets = latestWork;
  const nativeReviews = room?.reviewThreads ?? [];
  const openReviews = nativeReviews.filter((thread) => !thread.closed);
  const currentReview = nativeReviews.find((thread) => thread.issueUrl === selectedTicket?.url && thread.actor === selectedReviewer);
  const finishedReviews = openReviews.filter((thread) => thread.status === "done" && queue.some(({ url, pr }) => url === thread.issueUrl && pr));
  const threadActivity: Record<string, ThreadPhase> = {};
  for (const ticket of queue) {
    const work = ticket.owner ? room?.workThreadActivity?.[ticket.owner] : undefined;
    const review = nativeReviews.find((entry) => entry.issueUrl === ticket.url && entry.actor === ticket.reviewer && !entry.closed);
    if (ticket.state === "review" && review?.status === "running") threadActivity[ticket.url] = review.activity ?? "reviewing";
    else if (ticket.state === "review" && review?.status === "failed") threadActivity[ticket.url] = "blocked";
    else if (ticket.state === "working" && work?.issueUrl === ticket.url) threadActivity[ticket.url] = work.phase;
  }
  const shownMessages = useMemo(() => selectedTicket
    ? messagesForTicketThread(room?.messages ?? [], selectedTicket, reviewingTicket, selectedReviewer) : room?.messages ?? [], [room?.messages, selectedTicket, reviewingTicket, selectedReviewer]);
  const shownCount = shownMessages.length;
  const visibleMessages = shownMessages.slice(-messageLimit);
  const hiddenCount = shownCount - visibleMessages.length;
  const draftKey = "issue-room.draft." + (room?.issue?.url ?? "") + ":" + (selectedTicket?.url ?? "room") + (reviewingTicket ? ":review:" + (selectedReviewer ?? "") : "");
  const draft = drafts[draftKey] ?? readRoomDraft(draftKey);
  const pullRequestFor = (actor: string) => latestWork.find((item) =>
    item.pr && item.state !== "done" && (item.owner === actor || item.reviewer === actor));
  const messagesBySequence = new Map(room?.messages.map((message) => [message.seq, message]));
  const answered = new Set(room?.messages.flatMap(({ from, replyTo }) => from === "you" && replyTo !== undefined ? [replyTo] : []));
  const decisions = (room?.messages ?? []).filter(({ kind, to, seq }) =>
    kind === "question" && [to].flat().includes("you") && !answered.has(seq)).reverse();
  const roomInvites = room?.invites ?? invites;
  const issue = room?.issue;
  const names = { ...defaultNames, ...Object.fromEntries(roster.map(({ actor, name }) => [actor, name])) };
  const displayTarget = (to: RoomRecipient) => [to].flat().map((actor) => names[actor] ?? actor).join(", ");
  const mention = mentionedRoomRecipient(draft, roster);
  const unknown = unknownRoomMention(draft, roster);
  const recipient = recipientOverride ?? (reviewingTicket ? selectedReviewer : selectedTicket?.owner ?? selectedTicket?.pickupRequestedBy) ?? "all";
  const target = replySource?.from ?? mention ?? recipient;
  const prefix = caret === null ? null : draft.slice(0, caret).match(/(?<![\w@/-])@([a-z0-9-]*)$/i);
  const query = prefix?.[1].toLowerCase();
  const suggestions = query === undefined || suggestionsDismissed || sending ? [] : agents.filter(({ actor, name, provider }) =>
    actor.startsWith(query) || name.toLowerCase().includes(query) || provider?.startsWith(query));
  const highlighted = Math.min(activeOption, suggestions.length - 1);
  const suggestedActor = suggestions[highlighted]?.actor;

  useEffect(() => {
    if (highlighted >= 0) optionList.current?.children.item(highlighted)?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let previousPayload: string | undefined;
    let etag: string | null = null;
    async function refresh() {
      try {
        const response = await fetch("/api/room", { headers: { Authorization: "Bearer " + token, ...(etag ? { "If-None-Match": etag } : {}) } });
        if (response.status === 304) {
          if (active) setLoadError(null);
          return;
        }
        const payload = await response.text();
        if (!response.ok) throw new Error("Could not reach the local room.");
        if (active && payload !== previousPayload) {
          const update: Room = JSON.parse(payload);
          setRoom(update);
          previousPayload = payload;
        }
        etag = response.headers.get("ETag");
        if (active) setLoadError(null);
      } catch (error) {
        if (active) setLoadError(error instanceof Error ? error.message : String(error));
      } finally {
        if (active) timer = roomWindow.setTimeout(refresh, 1300);
      }
    }
    void refresh();
    return () => { active = false; roomWindow.clearTimeout(timer); };
  }, [token, roomWindow]);

  useEffect(() => {
    if (overlay?.collapsed) return;
    const count = shownCount;
    const area = transcript.current;
    if (area && count > priorCount.current && area.dataset.followLatest !== "false") {
      area.scrollTop = area.scrollHeight;
    }
    priorCount.current = count;
  }, [shownCount, overlay?.collapsed]);

  useEffect(() => {
    const area = transcript.current;
    const earlier = earlierScroll.current;
    if (area && earlier) {
      area.scrollTop = earlier.top + area.scrollHeight - earlier.height;
      earlierScroll.current = null;
    }
    const seq = pendingMessageFocus.current;
    if (seq === null) return;
    const source = roomWindow.document.getElementById("room-message-" + seq);
    if (source) {
      source.focus({ preventScroll: true });
      source.scrollIntoView({ block: "nearest" });
      pendingMessageFocus.current = null;
    }
  }, [messageLimit, selectedTicketUrl, roomWindow]);

  function showEarlierMessages() {
    const area = transcript.current;
    if (area) earlierScroll.current = { height: area.scrollHeight, top: area.scrollTop };
    setMessageLimit((limit) => limit + messagePageSize);
  }

  useEffect(() => {
    if (overlay || !issue) return;
    function openJump(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setQuickJump(true);
      }
    }
    roomWindow.addEventListener("keydown", openJump);
    return () => roomWindow.removeEventListener("keydown", openJump);
  }, [issue, overlay, roomWindow]);

  const inspectLink = useCallback((event: MouseEvent<HTMLAnchorElement>, url: string) => {
    if (overlay || !inspectableReference(url) || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setInspector(url);
  }, [overlay]);

  const inspected = inspector && inspectableReference(inspector);
  const inspectedNumber = inspected ? inspected.label.split("#").at(-1) : undefined;
  const inspectedWork = inspected ? queue.find(({ url, pr }) => url === inspected.url || pr === inspected.url) : undefined;
  const jumpEntries: RoomJump[] = quickJump && issue ? [
    ...decisions.map(({ seq, text }) => ({
      key: "question-" + seq, label: text, hint: "Needs you", select: () => {
        const item = roomWindow.document.getElementById("room-decision-" + seq);
        item?.focus({ preventScroll: true });
        item?.scrollIntoView({ block: "nearest" });
      },
    })),
    { key: "connect", label: "Connect agents", hint: "Manage room connections", select: openAgentSettings },
    ...agents.map(({ actor, name }) => ({
      key: actor, label: name, hint: "Message @" + actor, select: () => {
        setReplySource(null);
        setRecipient(actor);
        setDelivery("queue");
        nextMessageId.current = null;
        composer.current?.focus();
      },
    })),
    ...[...new Set([issue.url, ...queue.flatMap(({ url, pr }) => pr ? [url, pr] : [url]),
      ...[...roomWindow.document.querySelectorAll<HTMLAnchorElement>('a[href^="https://github.com/"]')].map((anchor) => anchor.href)])]
      .flatMap((url) => {
        const ref = inspectableReference(url);
        return ref && ref.url === url ? [{ key: ref.url, label: ref.label,
          hint: room?.issueTitles?.[ref.url.toLowerCase()] ?? new URL(ref.url).pathname.split("/").slice(1, 3).join("/"),
          select: () => setInspector(ref.url) }] : [];
      }),
  ] : [];

  function selectMention(actor: string) {
    if (prefix?.index === undefined || caret === null) return;
    const tail = draft.slice(caret).replace(/^[a-z0-9-]*/i, "");
    const before = draft.slice(0, prefix.index) + "@" + actor;
    const needsSpace = !tail || !/^[\s.,:;!?]/.test(tail);
    const insertion = before + (needsSpace ? " " : "");
    const nextCaret = insertion.length + (/^ /.test(tail) ? 1 : 0);
    setDraft(insertion + tail);
    setCaret(nextCaret);
    setSuggestionsDismissed(true);
    nextMessageId.current = null;
    roomWindow.requestAnimationFrame(() => {
      composer.current?.focus();
      composer.current?.setSelectionRange(nextCaret, nextCaret);
    });
  }

  function setDraft(text: string) {
    setDrafts((current) => ({ ...current, [draftKey]: text }));
    try {
      if (text) roomWindow.localStorage.setItem(draftKey, text);
      else roomWindow.localStorage.removeItem(draftKey);
    } catch {
      // Retain the draft in this window when browser storage is unavailable.
    }
  }

  async function postMessage(text: string, to: RoomRecipient, id: string, replyTo?: number, mode?: "steer", ticketUrl?: string, thread?: "review") {
    const result = await requestRoom<Message>(token, { action: "post", kind: "message", to, text, id, replyTo, delivery: mode, issueUrl: ticketUrl, thread });
    setRoom((current) => current && !current.messages.some((message) => message.seq === result.seq)
      ? { ...current, messages: [...current.messages, result].sort((a, b) => a.seq - b.seq) }
      : current);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending || !room || unknown) return;
    setActionError(null);
    setSending(true);
    try {
      if (!room.issue) {
        setRoom(await requestRoom<Room>(token, { action: "issue", url: issueUrl }));
      } else {
        if (!draft.trim()) return;
        nextMessageId.current ??= crypto.randomUUID();
        const ticketUrl = selectedTicket?.url;
        const text = ticketUrl && !room.ticketThreads && !replySource ? draft.trimEnd() + "\n\n" + ticketUrl : draft;
        await postMessage(text, target, nextMessageId.current, replySource?.seq,
          room.steeringAvailable && delivery === "steer" && target === "codex" ? "steer" : undefined,
          room.ticketThreads ? ticketUrl : undefined, reviewingTicket && room.ticketThreads ? "review" : undefined);
        setDraft("");
        setDelivery("queue");
        setReplySource(null);
        nextMessageId.current = null;
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  }

  async function copyInvite(actor: string, reconnect = false) {
    const invitation = reconnect ? room?.reconnectPrompts?.[actor] : roomInvites[actor];
    if (!invitation) return;
    try {
      await navigator.clipboard.writeText(invitation);
      setCopied(reconnect ? actor + "-reconnect" : actor);
      setChatError(null);
    } catch {
      setInviteText(invitation);
      setChatError("Could not copy the invite automatically.");
    }
  }

  async function addChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (addingChat || !chatName.trim()) return;
    setAddingChat(true);
    setChatError(null);
    try {
      const updated = await requestRoom<Room>(token, { action: "add_participant", name: chatName, provider });
      setRoom(updated);
      setChatName("");
    } catch (error) {
      setChatError(error instanceof Error ? error.message : String(error));
    } finally {
      setAddingChat(false);
    }
  }

  function openAgentSettings() {
    setConnectionsOpen(true);
  }

  function setTicketError(url: string, message?: string) {
    setTicketErrors((errors) => ({ ...errors, [url]: message }));
  }

  async function changePushApproval(id: string, data: Record<string, unknown>, ticketUrl?: string) {
    if (pushBusy) return;
    setPushBusy(id);
    if (ticketUrl) setTicketError(ticketUrl);
    else setPushError(undefined);
    try {
      if (id === "send-feedback") {
        const sent = await requestRoom<Message>(token, data);
        setRoom((current) => current && ({ ...current, queue: current.queue?.map((ticket) =>
          ticket.url === ticketUrl && ticket.githubReview?.feedbackId === data.event && ticket.githubReview
            ? { ...ticket, githubReview: { ...ticket.githubReview, feedbackRecipient: typeof sent.to === "string" ? sent.to : undefined } } : ticket) }));
      } else setRoom(await requestRoom<Room>(token, data));
      if (ticketUrl && id === "fix-review") setTicketThreadOverride("work");
      if (ticketUrl && id === "review-fix") setTicketThreadOverride("review");
    }
    catch (error) {
      const message = error instanceof Error ? error.message : "Could not complete the action.";
      if (ticketUrl) setTicketError(ticketUrl, message);
      else setPushError(message);
    }
    finally { setPushBusy(undefined); }
  }

  async function closeReviewThread(thread: NonNullable<Room["reviewThreads"]>[number]) {
    if (closingThread) return;
    const key = thread.actor + ":" + thread.issueUrl;
    setClosingThread(key);
    setTicketError(thread.issueUrl);
    try {
      setRoom(await requestRoom<Room>(token, { action: "close_review_thread", reviewer: thread.actor, url: thread.issueUrl }));
    } catch (error) {
      setTicketError(thread.issueUrl, error instanceof Error ? error.message : "Could not close the thread.");
    } finally {
      setClosingThread(undefined);
    }
  }

  function selectTicket(url?: string, thread?: "work" | "review", reviewer?: string) {
    if ((url === selectedTicketUrl && thread === ticketThreadOverride && reviewer === reviewerOverride) || sending) return;
    setReplySource(null);
    setRecipient(undefined);
    setCaret(null);
    setDelivery("queue");
    setActionError(null);
    nextMessageId.current = null;
    if (transcript.current) {
      transcript.current.dataset.followLatest = "true";
      transcript.current.scrollTop = 0;
    }
    priorCount.current = 0;
    setMessageLimit(initialMessageCount);
    setSelectedTicketUrl(url);
    setTicketThreadOverride(thread);
    setReviewerOverride(reviewer);
  }

  const agentStrip = (
    <ul aria-label="Agent activity" className={"flex shrink-0 gap-x-4 gap-y-1 text-[12px] " + (overlay
      ? "overflow-x-auto border-b border-border-subtle bg-surface px-3 py-1.5"
      : "flex-wrap rounded-md border border-border-subtle bg-background px-3 py-2 sm:gap-x-6")}>
      {agents.filter(({ parent }) => !parent).map((agent) => {
        const pr = pullRequestFor(agent.actor)?.pr;
        return <li key={agent.actor} className={overlay ? "shrink-0" : "flex flex-wrap items-center gap-x-2 gap-y-1"}>
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-primary">{agent.name}</span><AgentActivity agent={agent} />
          </div>
          {pr && <AgentPullRequest url={pr} />}
        </li>;
      })}
    </ul>
  );

  const connectionSummary = (provider: "codex" | "claude") => {
    const matching = agents.filter((agent) => !agent.parent && agent.provider === provider && agent.connection === "connected");
    const connected = matching.length > 0;
    const listenerOnly = connected && provider === "claude" && matching.every(({ actor }) => !room?.managedSessions?.[actor]);
    return { connected, summary: listenerOnly ? "Listener connected" : connected ? matching.length + (matching.length === 1 ? " chat connected" : " chats connected") : "No chat connected" };
  };

  return (
    <main className={overlay ? "flex h-full min-h-0 flex-col" : "mx-auto min-h-dvh w-full max-w-[1660px] px-4 py-4 sm:px-6"}>
      {!overlay && <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border-subtle pb-3">
        <div className="min-w-0">
          <h1 className="app-page-title">Issue Room</h1>
          {issue && <a href={issue.url} target="_blank" rel="noreferrer" onClick={(event) => inspectLink(event, issue.url)}
            className="mt-1 inline-flex max-w-full items-center gap-1.5 break-all text-[12px] text-muted hover:text-accent-light">
            {issue.label} <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
          </a>}
        </div>
        {issue && <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="app-button-secondary min-h-11 sm:min-h-8" onClick={() => setQuickJump(true)}>Quick jump <kbd className="ml-1 hidden text-[11px] text-muted sm:inline">Ctrl K</kbd></button>
          <button type="button" className="app-button-primary min-h-11 sm:min-h-8" onClick={openAgentSettings}>Connect agents</button>
        </div>}
      </header>}

      {quickJump && <RoomQuickJump entries={jumpEntries} onClose={() => setQuickJump(false)} />}
      {connectionsOpen && room && issue && <IssueRoomAgentPicker token={token} available={room.managedConnections}
        providers={{ codex: connectionSummary("codex"), claude: connectionSummary("claude") }}
        onClose={() => setConnectionsOpen(false)}
        onConnect={async (provider, sessionId, name) => {
          setRoom(await requestRoom<Room>(token, { action: "connect_session", provider, sessionId, name }));
        }}
        advanced={<div aria-label="Participants">
      <ul className="mt-1 divide-y divide-border-subtle">
        {agents.map((agent) => {
          const { actor, name, parent, task, provider, connection } = agent;
          const active = latestWork.find((item) => item.owner === actor && (item.state === "working" || item.state === "waiting"));
          const pr = pullRequestFor(actor);
          const managed = room.managedSessions?.[actor];
          return (
          <li key={actor} className="py-3">
            <p className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[13px] font-medium text-primary">
              <span className="min-w-0 break-words">{name}</span>
              {actor !== "you" && <AgentActivity agent={agent} />}
            </p>
            {actor !== "you" && (
              <div>
                <p className="mt-1 break-all text-[12px] text-muted">@{actor}</p>
                {active && <p className="mt-1 break-words text-[12px] text-muted">Ticket <a href={active.url} target="_blank" rel="noreferrer" className={messageLinkStyle}>{active.label}</a></p>}
                {pr?.pr && <p className="mt-1 break-words text-[12px] text-muted">
                  <AgentPullRequest url={pr.pr} />
                  {pr.reviewer === actor ? " · Assigned review" : pr.state === "review" ? " · In review" : ""}
                </p>}
                {parent && <p className="mt-1 break-words text-[12px] text-muted">Delegated by {names[parent] ?? "@" + parent}</p>}
                {task && <p className="mt-1 break-words text-[12px] leading-4 text-secondary">{task}</p>}
                {!parent && (
                  <p className="mt-1 text-[12px] text-secondary">
                    {managed ? managed.failure ?? "Managed by Issue Room"
                      : connection === "connected" ? "Connected"
                      : connection === "waiting" ? "Waiting for the chat"
                      : provider === "claude" ? "Open the existing chat in Claude Code to connect."
                      : actor === "codex" ? "The local launcher reconnects the saved Codex chat."
                      : "Use the invite in the Codex chat you want to add."}
                  </p>
                )}
                {managed?.failure && (
                  <button type="button" className="app-button-secondary mt-2 min-h-11 sm:min-h-8"
                    onClick={() => {
                      setChatError(null);
                      void requestRoom<Room>(token, { action: "retry_session", actor })
                        .then(setRoom).catch((error: unknown) => setChatError(error instanceof Error ? error.message : "Could not retry this chat."));
                    }}>
                    Retry message
                  </button>
                )}
                {!parent && connection !== "connected" && room.reconnectPrompts?.[actor] && (
                  <button type="button" className="app-button-secondary mt-2 min-h-11 sm:min-h-8" onClick={() => void copyInvite(actor, true)}>
                    <Copy aria-hidden="true" className="size-3.5" /> {copied === actor + "-reconnect" ? "Copied" : "Copy reconnect prompt"}
                  </button>
                )}
                {!parent && roomInvites[actor] && (
                  <button type="button" aria-label={"Copy invite for " + name} className="mt-1 inline-flex items-center gap-1.5 rounded-md py-1 text-[12px] text-accent-light hover:underline focus-visible:ring-2 focus-visible:ring-accent" onClick={() => void copyInvite(actor)}>
                    <Copy aria-hidden="true" className="size-3.5" /> {copied === actor ? "Copied" : "Copy invite"}
                  </button>
                )}
              </div>
            )}
          </li>
          );
        })}
      </ul>
      <details className="mt-1 border-t border-border-subtle pt-2 text-[12px] text-muted">
        <summary className="cursor-pointer py-1 font-medium text-primary">Add a chat</summary>
        <form onSubmit={addChat} className="mt-2 space-y-2">
          <label className="block">
            Chat name
            <input className="app-input mt-1 w-full" value={chatName} placeholder="Codex mobile" maxLength={32} onChange={(event) => setChatName(event.target.value)} required />
          </label>
          <label className="block">
            Agent
            <select className="app-input mt-1 w-full" value={provider} onChange={(event) => setProvider(event.target.value as "codex" | "claude")}>
              <option value="codex">Codex</option>
              <option value="claude">Claude</option>
            </select>
          </label>
          <button className="app-button-secondary w-full" disabled={addingChat || !chatName.trim()}>Add chat</button>
        </form>
      </details>
      {chatError && <p role="alert" className="mt-2 break-words text-[12px] text-red-700 dark:text-red-300">{chatError}</p>}
      {inviteText && <textarea aria-label="Chat invite" readOnly rows={4} className="app-input mt-2 h-auto w-full resize-y py-1.5 text-[12px]" value={inviteText} />}
      <p className="mt-2 text-[12px] leading-4 text-muted">Paste the invite or reconnect prompt into the chat you want to connect.</p>
    </div>} />}
      {loadError && <p role="alert" className="mt-4 px-3 text-[13px] text-red-700 dark:text-red-300">{loadError}</p>}
      {!room && !loadError && <p role="status" className="mt-4 px-3 text-[13px] text-muted">Opening room…</p>}
      {overlay && room && !issue && <p className="m-3 text-[13px] text-secondary">Link a GitHub issue in the <a href="/issue-room" target="_blank" rel="noreferrer" className={messageLinkStyle}>Issue Room</a> to start chatting.</p>}
      {!overlay && room && !room.issue && (
        <form onSubmit={submit} className="app-panel mt-5 max-w-[640px] space-y-3 p-4">
          <label htmlFor="room-issue" className="block text-[14px] font-semibold text-primary">GitHub issue or pull request</label>
          <div className="flex flex-wrap items-center gap-2">
            <input id="room-issue" required type="url" value={issueUrl} onChange={(event) => setIssueUrl(event.target.value)} className="app-input min-w-0 flex-1" placeholder="https://github.com/org/repo/issues/123" />
            <button className="app-button-primary" disabled={sending || !issueUrl.trim()}>Open issue room</button>
          </div>
          {actionError && <p role="alert" className="text-[13px] text-red-700 dark:text-red-300">{actionError}</p>}
        </form>
      )}
      {room && issue && (
        <div className={overlay ? "flex min-h-0 flex-1 flex-col" : "mt-3 grid min-w-0 items-start gap-3 lg:grid-cols-[186px_minmax(0,1fr)_minmax(255px,0.53fr)] xl:grid-cols-[218px_minmax(0,1fr)_minmax(292px,0.51fr)]"}>
          {!overlay && <div className="min-w-0">
            <details open={showSuggestions} onToggle={(event) => setShowSuggestions(event.currentTarget.open)} className="mb-2 border-b border-border-subtle px-2 pb-2">
              <summary className="min-h-8 cursor-pointer text-[13px] font-semibold text-primary">Find tickets</summary>
              {showSuggestions && <SuggestedWork key={suggestionRefresh} token={token} issueUrl={issue.url} queue={queue}
                agents={agents.filter(({ provider, parent }) => provider && !parent)}
                onAssignIssue={async (url, lead) => {
                  const next = await requestRoom<Room>(token, { action: "request_ticket_pickup", url, lead });
                  setRoom(next);
                  selectTicket(next.queue?.find((ticket) => ticket.url.toLowerCase() === url.toLowerCase())?.url ?? url);
                  setShowSuggestions(false);
                }} />}
            </details>
            <IssueRoomTickets tickets={tickets} selected={selectedTicket?.url} titles={room.issueTitles ?? {}} names={names} activity={threadActivity}
              onSelect={selectTicket} refreshing={refreshingTickets} onRefresh={async () => {
                setRefreshingTickets(true);
                setRefreshError(undefined);
                try {
                  setRoom(await requestRoom<Room>(token, { action: "refresh_tickets" }));
                  setSuggestionRefresh((count) => count + 1);
                  setShowSuggestions(true);
                } catch (error) { setRefreshError(error instanceof Error ? error.message : "Could not refresh tickets."); }
                finally { setRefreshingTickets(false); }
              }} />
            {refreshError && <p role="alert" className="px-2 text-[12px] text-red-700 dark:text-red-300">{refreshError}</p>}
          </div>}
          <div className={overlay ? "flex min-h-0 flex-1 flex-col" : "min-w-0 lg:sticky lg:top-[68px]"}>
          {overlay && agentStrip}
          <section className={overlay ? "flex min-h-0 flex-1 flex-col bg-surface" : "app-panel flex min-w-0 flex-col overflow-hidden [font-family:system-ui,sans-serif] lg:max-h-[max(420px,calc(100dvh-88px))]"} aria-label="Issue conversation">
            {!overlay && !selectedTicket && <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-2.5 sm:px-5">
              <h2 className="text-[14px] font-semibold text-primary">Chat</h2>
              <label className="flex min-h-9 items-center gap-1.5 text-[12px] text-muted"><input type="checkbox" checked={compact} onChange={(event) => setCompact(event.target.checked)} /> Compact updates</label>
            </div>}
            {selectedTicket && (
              <header className="shrink-0 border-b border-border-subtle bg-bg-secondary px-4 py-3.5 sm:px-5">
                <h2 className="max-w-[65ch] break-words text-[16px] font-semibold leading-[1.35] text-primary">
                  {room.issueTitles?.[selectedTicket.url.toLowerCase()] ?? selectedTicket.label}
                </h2>
                <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px] leading-5 text-secondary">
                  <a href={selectedTicket.url} target="_blank" rel="noreferrer" className={messageLinkStyle}>Issue #{selectedTicket.url.split("/").at(-1)}</a>
                  {room.githubAssignees?.[selectedTicket.url.toLowerCase()] && <span>GitHub assignee{" "}
                    {room.githubAssignees[selectedTicket.url.toLowerCase()].map((login) => "@" + login).join(", ") || "Unassigned"}</span>}
                  {selectedTicket.pr && <AgentPullRequest url={selectedTicket.pr} />}
                  {reviewingTicket ? (
                    <>
                      {selectedTicket.owner && <span>Author <strong className="font-medium text-primary">{names[selectedTicket.owner] ?? selectedTicket.owner}</strong></span>}
                      {selectedReviewer && <span>Reviewer <strong className="font-medium text-primary">{names[selectedReviewer] ?? selectedReviewer}</strong></span>}
                    </>
                  ) : <span>{selectedTicket.owner ? "Room agent " + (names[selectedTicket.owner] ?? selectedTicket.owner) : "No room agent"}</span>}
                </div>
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border-subtle pt-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-secondary">
                    <span role="status" className={"inline-flex items-center gap-1.5 font-medium " + (ticketReviewNeedsAction(selectedTicket)
                      ? threadPhases.blocked.color : currentReview?.status === "running"
                      ? threadPhases[currentReview.activity ?? "reviewing"].color : currentReview?.status === "failed"
                        ? threadPhases.blocked.color : "text-primary")}>
                      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
                      {selectedTicket.runNotice?.label ?? (selectedTicket.audit && !selectedTicket.pr && selectedTicket.audit.status !== "fixing" ? auditStatus[selectedTicket.audit.status]
                        : ticketReviewStatus(selectedTicket) ?? (currentReview?.closed ? "Review chat closed" : currentReview?.status === "done" ? "Review needs a verdict"
                        : currentReview?.status === "failed" ? "Review blocked" : currentReview
                          ? threadPhases[currentReview.activity ?? "reviewing"].label : ticketStatus[selectedTicket.state]))}
                    </span>
                  </div>
                  {selectedTicket.pr && currentReview?.status === "done" && !currentReview.closed && <button type="button"
                    className="app-button-secondary min-h-11 sm:min-h-8" disabled={Boolean(closingThread)}
                    onClick={() => void closeReviewThread(currentReview)}>Close thread</button>}
                </div>
                {nextAction && <p className="mt-2 text-[12px] text-secondary">
                  <span className="font-medium text-primary">Next</span>{" · "}{nextAction.action}
                  {nextAction.actor && " · " + (names[nextAction.actor] ?? nextAction.actor)}
                </p>}
                {selectedTicket.pr && selectedTicket.state !== "done" && selectedTicket.pullReviewStatus !== "approved" && <p className="mt-1 text-[12px] text-secondary">
                  {githubReviewStatus(selectedTicket)}
                </p>}
                {selectedTicket.state === "review" && selectedGitHub && !waitingForCoworker(selectedTicket) && !selectedGitHub.draft && !selectedGitHub.queuedForMerge && (
                  selectedTicket.pullReviewStatus === "approved" && !selectedTicket.reviewFix
                    && selectedGitHub.mergeState === "CLEAN" && (!selectedGitHub.checks || selectedGitHub.checks === "SUCCESS")
                    && !selectedGitHub.unresolved && selectedGitHub.decision !== "REVIEW_REQUIRED" && selectedGitHub.decision !== "CHANGES_REQUESTED" ? (
                      <button type="button" className="app-button-primary mt-2 min-h-11 sm:min-h-8" disabled={Boolean(pushBusy) || !room.githubTicketActions}
                        onClick={() => void changePushApproval("enqueue-github", { action: "enqueue_github_pr", url: selectedTicket.url, head: selectedGitHub.head }, selectedTicket.url)}>
                        {pushBusy === "enqueue-github" ? "Checking GitHub…" : room.githubTicketActions ? "Add to merge queue" : "Merge queue action needs room restart"}
                      </button>
                    ) : (selectedGitHub.decision === "REVIEW_REQUIRED" || selectedGitHub.count > 0) && (
                      <form key={selectedTicket.url + ":github-review"} className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(event) => {
                        event.preventDefault();
                        const reviewer = new FormData(event.currentTarget).get("reviewer");
                        if (typeof reviewer === "string" && reviewer.trim()) void changePushApproval("request-github-review", {
                          action: "request_github_review", url: selectedTicket.url, reviewer,
                        }, selectedTicket.url);
                      }}>
                        <input name="reviewer" aria-label="GitHub reviewer" className="app-input min-h-11 w-44 max-w-full sm:min-h-8" required
                          defaultValue={selectedGitHub.requested.length === 1 ? selectedGitHub.requested[0] : ""} placeholder="GitHub user or org/team" />
                        <button type="submit" className="app-button-secondary min-h-11 sm:min-h-8" disabled={Boolean(pushBusy) || !room.githubTicketActions}>
                          {pushBusy === "request-github-review" ? "Requesting…" : room.githubTicketActions ? "Request GitHub review" : "Review action needs room restart"}
                        </button>
                      </form>
                    )
                )}
                {selectedTicket.pr && selectedTicket.githubReview?.coworkerFeedback && <form key={selectedTicket.githubReview.feedbackId ?? selectedTicket.url}
                  className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-[12px]" onSubmit={(event) => {
                    event.preventDefault();
                    const lead = new FormData(event.currentTarget).get("agent");
                    if (lead) void changePushApproval("send-feedback", { action: "pr_follow_up", url: selectedTicket.pr,
                      event: selectedTicket.githubReview?.feedbackId, lead }, selectedTicket.url);
                  }}>
                  <a href={selectedTicket.pr} target="_blank" rel="noreferrer" className="font-medium text-accent-light underline underline-offset-2">Open GitHub feedback</a>
                  {selectedTicket.githubReview.feedbackRecipient ? <span className="text-secondary" role="status">
                    Assigned to {names[selectedTicket.githubReview.feedbackRecipient] ?? selectedTicket.githubReview.feedbackRecipient}
                  </span> : selectedTicket.githubReview.feedbackId && <div className="flex flex-wrap items-center gap-2">
                    <select name="agent" aria-label="Agent for GitHub feedback" defaultValue={selectedTicket.owner ?? ""}
                      className="app-input min-h-11 sm:min-h-8" disabled={Boolean(pushBusy)}>
                      {agents.filter(({ provider, parent }) => provider && !parent).map(({ actor }) => <option key={actor} value={actor}>{names[actor] ?? actor}</option>)}
                    </select>
                    <button type="submit" className="app-button-secondary min-h-11 sm:min-h-8" disabled={Boolean(pushBusy)}>
                      {pushBusy === "send-feedback" ? "Assigning…" : "Assign feedback"}
                    </button>
                  </div>}
                </form>}
                {selectedTicket.detail && !reviewingTicket && !selectedTicket.blocker && !nextAction && <MessageText text={formatAgentMessage(selectedTicket.detail)} issueUrl={issue.url} agents={agents} onInspect={inspectLink} />}
                {selectedTicket.audit?.status === "passed" && !selectedTicket.pr && <button type="button"
                  className="app-button-primary mt-2 min-h-11 sm:min-h-8" disabled={Boolean(pushBusy) || Boolean(selectedTicket.openPrRequested)}
                  onClick={() => void changePushApproval("open-pr", { action: "request_open_pr", url: selectedTicket.url }, selectedTicket.url)}>
                  {selectedTicket.openPrRequested === "delivered" ? "Author received PR request" : selectedTicket.openPrRequested ? "PR request sent" : "Ask author to open PR"}
                </button>}
                {pushBusy === "open-pr" && <p role="status" className="mt-1 text-[12px] text-secondary">Sending request…</p>}
                {selectedTicket.pr && (selectedTicket.reviewFix?.status === "done" || selectedTicket.reviewFix?.status === "review_blocked") && <button type="button"
                  className="app-button-primary mt-2 min-h-11 sm:min-h-8" disabled={Boolean(pushBusy)}
                  onClick={() => void changePushApproval("review-fix", { action: "review_local_fix", url: selectedTicket.url }, selectedTicket.url)}>
                  {selectedTicket.reviewFix.error ? "Retry fix review" : "Request fix review"}</button>}
                {selectedTicket.reviewFix?.status === "approved" && <button type="button"
                  className="app-button-primary mt-2 min-h-11 sm:min-h-8" disabled={Boolean(pushBusy)}
                  onClick={() => void changePushApproval("publish-fix", { action: "publish_local_fix", url: selectedTicket.url }, selectedTicket.url)}>Ask author to update PR</button>}
                {!selectedGitHub?.coworkerFeedback && ["ci", "changes"].includes(selectedTicket.pullReviewStatus ?? "") &&
                  (!selectedTicket.reviewFix || selectedTicket.reviewFix.status === "failed") && <button type="button"
                    className="app-button-primary mt-2 min-h-11 sm:min-h-8" disabled={Boolean(pushBusy)}
                    onClick={() => void changePushApproval("fix-review", { action: "request_review_fix", url: selectedTicket.url }, selectedTicket.url)}>
                    {selectedTicket.reviewFix ? "Retry with " : "Send fix to "}{names[selectedTicket.owner ?? ""] ?? "author"}
                  </button>}
                {selectedTicket.reviewFix?.status === "changes_requested" &&
                  <IssueRoomTicketAction key={selectedTicket.url + ":follow-up"} ticket={selectedTicket} followUp reviewThreads={[]}
                    agents={agents.filter(({ provider, parent }) => provider && !parent)}
                    onSend={async (actor) => {
                      setRoom(await requestRoom<Room>(token, { action: "request_review_fix", url: selectedTicket.url, lead: actor }));
                      selectTicket(selectedTicket.url, "work");
                    }} />}
                {(selectedTicket.runNotice || selectedTicket.blocker || selectedTicket.reviewFix?.error) &&
                  <details className="mt-2 text-[12px] leading-5 text-secondary">
                    <summary className="cursor-pointer">View blocker details</summary>
                    <MessageText text={formatAgentMessage(selectedTicket.runNotice?.detail ?? selectedTicket.blocker ?? selectedTicket.reviewFix?.error ?? "")}
                      issueUrl={issue.url} agents={agents} onInspect={inspectLink} />
                  </details>}
                {!selectedTicket.pr && selectedTicket.audit?.status === "changes" &&
                  <IssueRoomTicketAction key={selectedTicket.url + ":audit-follow-up"} ticket={selectedTicket} followUp reviewThreads={[]}
                    agents={agents.filter(({ actor, provider, parent }) => actor === selectedTicket.owner && provider && !parent
                      && !queue.some((item) => item.owner === actor && ["working", "waiting"].includes(item.state)))}
                    onSend={async (actor) => {
                      setRoom(await requestRoom<Room>(token, { action: "assign_audit_fix", url: selectedTicket.url, lead: actor, id: crypto.randomUUID() }));
                      selectTicket(selectedTicket.url, "work");
                    }} />}
                {room.ticketActions && (selectedTicket.state === "queued" || (!selectedTicket.pr && selectedTicket.state === "working" && selectedTicket.reviewFix?.status === "failed")
                  || (selectedTicket.state === "review" &&
                  (selectedTicket.audit && !selectedTicket.pr ? ["ready", "blocked"].includes(selectedTicket.audit.status)
                    : !selectedTicket.githubReview && !selectedTicket.reviewFix && !["ci", "changes", "blocked", "approved", "running"].includes(selectedTicket.pullReviewStatus ?? "")))) && (
                  <IssueRoomTicketAction key={selectedTicket.url + ":" + selectedTicket.state + ":" + (selectedReviewer ?? "")} ticket={selectedTicket}
                    reviewThreads={(room.reviewThreads ?? []).filter((thread) => thread.issueUrl === selectedTicket.url)}
                    agents={agents.filter((agent) => !agent.parent && agent.provider
                      && (selectedTicket.state === "review" && selectedTicket.audit?.status !== "changes" ? agent.actor !== selectedTicket.owner
                        : selectedTicket.state === "working" ? agent.actor === selectedTicket.owner : true))}
                    onSend={async (actor) => {
                      const reviewing = selectedTicket.state === "review";
                      setRoom(await requestRoom<Room>(token, reviewing
                        ? { action: "request_ticket_review", url: selectedTicket.url, reviewer: actor }
                        : { action: "request_ticket_pickup", url: selectedTicket.url, lead: actor, id: crypto.randomUUID() }));
                      if (reviewing) selectTicket(selectedTicket.url, "review", actor);
                    }} />
                )}
                {ticketErrors[selectedTicket.url] && <p role="alert" className="mt-2 text-[12px] text-red-700 dark:text-red-300">{ticketErrors[selectedTicket.url]}</p>}
                <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 text-[12px] text-secondary">
                  {(selectedTicket.pr || selectedTicket.audit) && <button type="button" className="min-h-11 font-medium text-secondary hover:text-primary hover:underline underline-offset-4 sm:min-h-8"
                    onClick={() => selectTicket(selectedTicket.url, reviewingTicket ? "work" : "review")}>
                    {reviewingTicket ? selectedTicket.reviewFix ? "Fix chat" : "Ticket thread" : "Review thread"}
                  </button>}
                  <label className="ml-auto flex min-h-11 items-center gap-1.5 sm:min-h-8"><input type="checkbox" checked={compact}
                    onChange={(event) => setCompact(event.target.checked)} /> Compact updates</label>
                </div>
              </header>
            )}
            <div ref={transcript} role="log" aria-label="Conversation" className={"overflow-y-auto [scrollbar-color:var(--color-border)_transparent] [scrollbar-width:thin] " + (overlay ? "min-h-0 flex-1 px-3 py-2" : "min-h-[112px] max-h-[44dvh] px-4 py-3 sm:px-5 lg:min-h-20 lg:max-h-[56dvh]")} onScroll={(event) => {
              const area = event.currentTarget;
              area.dataset.followLatest = String(area.scrollHeight - area.scrollTop - area.clientHeight < 100);
            }}>
              {shownMessages.length === 0 ? (
                <div className="py-2">
                  <h2 className="text-[14px] font-semibold text-primary">{selectedTicket ? "No messages in this thread yet" : "Start with a handoff"}</h2>
                  {!selectedTicket && <p className="mt-1 max-w-[55ch] text-[13px] leading-5 text-muted">{overlay ? "Type a message or use @ to pick an agent." : "Invite Codex and Claude from their working chats. Then post a message to the room or address one agent directly."}</p>}
                </div>
              ) : (
                <>
                {hiddenCount > 0 && <button type="button" className="app-button-secondary mb-2 min-h-11 sm:min-h-8" onClick={showEarlierMessages}>
                  Load earlier messages
                </button>}
                <ol className="divide-y divide-border-subtle">
                  {visibleMessages.map((message) => {
                    const source = message.replyTo === undefined ? undefined : messagesBySequence.get(message.replyTo);
                    const agentMessage = message.from !== "you";
                    const displayText = agentMessage ? formatAgentMessage(message.text) : message.text;
                    const compactSummary = compact && !overlay && agentMessage && message.kind !== "question"
                      && displayText.length > 240 ? recapBullets(displayText).join("\n\n") : "";
                    return (
                    <li key={message.seq} id={"room-message-" + message.seq} tabIndex={-1} className="py-3 first:pt-1 last:pb-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
                        <span className="text-[13px] font-semibold text-primary">{names[message.from] ?? message.from}</span>
                        {message.to !== "all" && <span className="text-muted">to {displayTarget(message.to)}</span>}
                        {message.kind === "question" && <span className="font-medium text-accent-light">Question</span>}
                        {message.kind === "review" && <span className="font-medium text-accent-light">Review requested</span>}
                        <time className="ml-auto text-muted" dateTime={message.timestamp}>{timeLabel(message.timestamp)}</time>
                      </div>
                      {source && (
                        <button type="button" className="mt-1.5 block max-w-full rounded-lg bg-bg-secondary px-2.5 py-1.5 hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent" onClick={(event) => {
                          const original = event.currentTarget.ownerDocument.getElementById("room-message-" + source.seq);
                          if (!original && !sending) {
                            const inThread = shownMessages.some(({ seq }) => seq === source.seq);
                            if (!inThread) selectTicket();
                            pendingMessageFocus.current = source.seq;
                            const history = inThread ? shownMessages : room.messages;
                            const index = history.findIndex(({ seq }) => seq === source.seq);
                            setMessageLimit(Math.max(initialMessageCount, history.length - index));
                          }
                          original?.focus({ preventScroll: true });
                          original?.scrollIntoView({ block: "nearest" });
                        }}>
                          <ReplyPreview source={source} name={names[source.from] ?? source.from} />
                        </button>
                      )}
                      {compactSummary ? (
                        <>
                          <MessageText text={compactSummary} issueUrl={issue.url} agents={agents} onInspect={inspectLink} />
                          <details className="group mt-1.5" onToggle={(event) => {
                            if (event.currentTarget.open && !expandedMessages.has(message.seq)) {
                              setExpandedMessages((current) => new Set([...current, message.seq]));
                            }
                          }}>
                            <summary className="min-h-8 cursor-pointer py-1.5 text-[12px] font-medium text-muted hover:text-primary">
                              <span className="group-open:hidden">Full message</span>
                              <span className="hidden group-open:inline">Hide full message</span>
                            </summary>
                            {expandedMessages.has(message.seq) && <div className="border-l border-border-subtle pl-3">
                              <MessageText text={displayText} issueUrl={issue.url} agents={agents} onInspect={inspectLink} />
                            </div>}
                          </details>
                        </>
                      ) : <MessageText text={displayText} issueUrl={issue.url} agents={agents} onInspect={inspectLink} />}
                      {message.from === "you" && message.to !== "all" && (
                        <p className="mt-1.5 text-[12px] text-muted">
                          {typeof message.to === "string"
                            ? message.steered ? "Added to the active Codex turn"
                              : message.fetchedBy?.includes(message.to) ? "Delivered to " + displayTarget(message.to)
                              : message.delivery === "steer" ? "Steer requested · waiting for Codex"
                              : "Queued for " + displayTarget(message.to)
                            : (message.fetchedBy?.length ?? 0) + " of " + message.to.length + " chats fetched"}
                        </p>
                      )}
                      {message.from !== "you" && (
                        <button type="button" aria-label={"Reply to " + (names[message.from] ?? message.from)} className="mt-1 inline-flex min-h-8 items-center gap-1.5 rounded-md pr-2 text-[12px] font-medium text-muted hover:text-primary focus-visible:ring-2 focus-visible:ring-accent" onClick={() => {
                          setReplySource(message);
                          nextMessageId.current = null;
                          composer.current?.focus();
                        }} disabled={sending}>
                          <Reply aria-hidden="true" className="size-3.5" /> Reply
                        </button>
                      )}
                    </li>
                    );
                  })}
                </ol>
                </>
              )}
            </div>
            <form onSubmit={submit} className={"shrink-0 border-t border-border-subtle bg-bg-secondary " + (overlay ? "space-y-2 p-2.5" : "space-y-3 p-4")}>
              <label htmlFor="room-message" className="sr-only">Message</label>
              {replySource && (
                <div className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface pl-2.5">
                  <ReplyPreview source={replySource} name={"Replying to " + (names[replySource.from] ?? replySource.from)} />
                  <button type="button" aria-label="Cancel reply" className="grid size-10 shrink-0 place-items-center rounded-md text-muted hover:text-primary focus-visible:ring-2 focus-visible:ring-accent" onClick={() => {
                    setReplySource(null);
                    nextMessageId.current = null;
                    composer.current?.focus();
                  }} disabled={sending}>
                    <X aria-hidden="true" className="size-4" />
                  </button>
                </div>
              )}
              <div className={overlay ? "relative" : undefined} onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setCaret(null);
              }}>
                <textarea
                  ref={composer}
                  id="room-message"
                  className={"app-input w-full leading-5 " + (overlay ? "min-h-11 resize-none py-1.5" : "min-h-20 resize-y py-2.5")}
                  rows={overlay ? 2 : 3}
                  value={draft}
                  placeholder="Write a message or @mention a chat"
                  maxLength={4000}
                  readOnly={sending}
                  aria-autocomplete="list"
                  aria-controls={suggestions.length ? "room-mentions" : undefined}
                  aria-activedescendant={suggestedActor ? "room-mention-" + suggestedActor : undefined}
                  onFocus={(event) => setCaret(event.currentTarget.selectionStart)}
                  onSelect={(event) => {
                    const start = event.currentTarget.selectionStart;
                    const end = event.currentTarget.selectionEnd;
                    const next = start === end ? start : null;
                    if (next === caret) return;
                    setCaret(next);
                    setActiveOption(0);
                    setSuggestionsDismissed(false);
                  }}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setCaret(event.target.selectionStart);
                    setActiveOption(0);
                    setSuggestionsDismissed(false);
                    nextMessageId.current = null;
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.shiftKey) return;
                    if (suggestions.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                      event.preventDefault();
                      const step = event.key === "ArrowDown" ? 1 : -1;
                      setActiveOption((highlighted + step + suggestions.length) % suggestions.length);
                    } else if (suggestions.length && event.key === "Escape") {
                      event.preventDefault();
                      setSuggestionsDismissed(true);
                    } else if (event.key === "Enter") {
                      event.preventDefault();
                      if (event.repeat) return;
                      if (suggestedActor) selectMention(suggestedActor);
                      else event.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
                {suggestions.length > 0 && (
                  <ul ref={optionList} id="room-mentions" role="listbox" aria-label="Chat suggestions" className={"max-h-36 overflow-y-auto rounded-lg border border-border-subtle bg-surface p-1 " + (overlay ? "absolute inset-x-0 bottom-full z-10 mb-1 shadow-lg" : "mt-1")}>
                    {suggestions.map(({ actor, name }, index) => (
                      <li
                        key={actor}
                        id={"room-mention-" + actor}
                        role="option"
                        aria-selected={index === highlighted}
                        className={"flex min-h-10 cursor-pointer flex-wrap items-center gap-x-2 rounded-md px-2.5 py-1.5 text-[13px] " + (index === highlighted ? "bg-accent-light/10 ring-1 ring-inset ring-accent-light/50" : "hover:bg-bg-secondary")}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => selectMention(actor)}
                      >
                        <span className="font-medium text-primary">{name}</span>
                        <span className="break-all text-[12px] text-secondary">@{actor}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {unknown && !suggestions.length && <p role="status" className="break-words text-[13px] text-muted">No chat named @{unknown}.</p>}
              {actionError && <p role="alert" className="break-words text-[13px] text-red-700 dark:text-red-300">{actionError}</p>}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {replySource || mention || suggestedActor ? (
                    <p className="flex min-h-10 items-center gap-2 rounded-lg border border-border-subtle bg-surface px-3 py-1 text-[13px]">
                      <span className="text-[12px] text-muted">To</span>
                      <span className="break-words font-medium text-primary">{displayTarget(replySource ? target : suggestedActor ?? target)}</span>
                    </p>
                  ) : (
                    <>
                      <label htmlFor="room-recipient" className="text-[12px] text-muted">To</label>
                      <select id="room-recipient" className="app-input" value={recipient} onChange={(event) => { setRecipient(event.target.value); nextMessageId.current = null; }} disabled={sending}>
                        <option value="all">Everyone</option>
                        {agents.map(({ actor, name }) => <option key={actor} value={actor}>{name}</option>)}
                      </select>
                    </>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {suggestions.length > 0 && (
                    <p className="hidden items-center gap-1 text-[12px] text-muted sm:flex">
                      <ArrowUp aria-hidden="true" className="size-3" /><ArrowDown aria-hidden="true" className="size-3" /> Move · Enter selects
                    </p>
                  )}
                  {!overlay && room.steeringAvailable && target === "codex" && <select aria-label="Message delivery" value={delivery} disabled={sending}
                    className="app-input" onChange={(event) => {
                      setDelivery(event.target.value === "steer" ? "steer" : "queue");
                      nextMessageId.current = null;
                    }}>
                    <option value="queue">Queue</option><option value="steer">Steer Codex</option>
                  </select>}
                  <button className="app-button-primary focus-visible:ring-2 focus-visible:ring-accent" disabled={sending || !draft.trim() || Boolean(unknown || suggestedActor)}>
                    <ArrowUp aria-hidden="true" className="size-4" /> Send
                  </button>
                </div>
              </div>
            </form>
          </section>
          </div>
          {!overlay && <div className="min-w-0 space-y-3">
            {inspector && <RoomInspector key={inspector} token={token} href={inspector}
              owner={inspectedWork?.owner ? names[inspectedWork.owner] ?? inspectedWork.owner : undefined}
              update={inspectedWork?.detail ?? [...room.messages].reverse().find(({ text, from }) => from !== "you"
                && (text.includes(inspected ? inspected.url : inspector) || (inspectedNumber && new RegExp("\\b(?:PR\\s*|issue\\s*)?#" + inspectedNumber + "\\b", "i").test(text))))?.text.slice(0, 500)}
              onClose={() => setInspector(undefined)} />}
            {room.agentThreadCounts && <section className="app-panel px-4 py-3" aria-label="Agent threads">
              <h2 className="text-[13px] font-semibold text-primary">Agent threads</h2>
              <ul className="mt-2 space-y-1.5">
                {agents.filter((agent) => !agent.parent).map((agent) => {
                  const count = room.agentThreadCounts?.[agent.actor];
                  return <li key={agent.actor} className="flex flex-wrap items-center justify-between gap-x-3 text-[12px] text-secondary">
                    <span className="font-medium text-primary">{agent.name}</span>
                    {count && <span>{count.total} open {count.total === 1 ? "thread" : "threads"}{count.active > 0 ? " · " + count.active + " reviewing" : ""}</span>}
                  </li>;
                })}
              </ul>
              {!selectedTicket && (queue.some((ticket) => ticket.owner) || openReviews.length > 0) && <ul className="mt-2 divide-y divide-border-subtle border-t border-border-subtle">
                {queue.filter((ticket) => ticket.owner).map((ticket) => {
                  const name = (ticket.reviewFix && ticket.pr ? "fix-" : "ticket-") + ticket.url.split("/").at(-1)
                    + "-" + (ticket.reviewFix?.actor ?? ticket.owner);
                  const report = ticket.owner ? room.workThreadActivity?.[ticket.owner] : undefined;
                  const phase = report?.issueUrl === ticket.url ? threadPhases[report.phase] : undefined;
                  const status = ticketReviewStatus(ticket) ?? (ticket.state === "working" ? phase?.label ?? "Activity unreported"
                    : ticket.state === "review" ? "Awaiting review" : ticketStatus[ticket.state]);
                  return <li key={ticket.url} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[12px]">
                    <button type="button" className="min-h-8 text-left text-primary hover:underline" onClick={() => selectTicket(ticket.url, "work")}>{name}</button>
                    <span className={phase?.color ?? "text-secondary"}>{status}</span>
                  </li>;
                })}
                {openReviews.map((thread) => {
                  const number = thread.issueUrl.split("/").at(-1);
                  const name = "review-" + number + "-" + thread.actor;
                  const phase = threadPhases[thread.activity ?? "reviewing"];
                  return <li key={thread.actor + ":" + thread.issueUrl} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[12px]">
                    <button type="button" className="min-h-8 text-left text-primary hover:underline" onClick={() => selectTicket(thread.issueUrl, "review", thread.actor)}>{name}</button>
                    <span className={thread.status === "running" ? phase.color : "text-secondary"}>
                      {thread.status === "running" ? phase.label : thread.status === "failed" ? "Blocked" : "Finished"}
                    </span>
                  </li>;
                })}
              </ul>}
            </section>}
            <IssueRoomWork key={issue.url}
              completedThreadCount={finishedReviews.length}
              completedThreads={finishedReviews.length > 0 && <ul className="mt-2 divide-y divide-border-subtle">
                {finishedReviews.map((thread) => {
                  const label = "review-" + thread.issueUrl.split("/").at(-1) + "-" + thread.actor;
                  return <li key={label} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[12px]">
                    <button type="button" className="min-h-8 text-left text-primary hover:underline"
                      onClick={() => selectTicket(thread.issueUrl, "review", thread.actor)}>{label} finished</button>
                    <button type="button" className="app-button-secondary min-h-11 sm:min-h-8" disabled={Boolean(closingThread)}
                      aria-label={"Close " + label} onClick={() => void closeReviewThread(thread)}>Close thread</button>
                  </li>;
                })}
              </ul>}
              queue={queue} decisions={decisions} names={names}
              issueUrl={issue.url}

              renderQuestion={(text) => <MessageText text={text} issueUrl={issue.url} agents={agents} onInspect={inspectLink} />}
              onSendReply={async (seq, text, id) => {
                const source = messagesBySequence.get(seq);
                if (!source) throw new Error("That question is no longer available.");
                await postMessage(text, source.from, id, seq);
              }}
              onSuggestReply={async (seq) => {
                const { text } = await requestRoom<{ text: string }>(token, { action: "suggest_reply", seq });
                return text;
              }}
              onReply={(seq) => {
                const source = messagesBySequence.get(seq);
                if (!source) return;
                setReplySource(source);
                nextMessageId.current = null;
                composer.current?.focus();
              }}
              pushApprovalCount={(room.pushRequests ?? []).filter(({ status }) => status === "pending").length}
              pushApprovals={room.askToPush !== undefined && <section className="mt-2" aria-label="Push approvals">
              <div className="flex flex-wrap items-center justify-between gap-x-3">
                <h2 className="text-[13px] font-semibold text-primary">Push approvals</h2>
                <label className="inline-flex min-h-11 items-center gap-2 text-[12px] text-secondary sm:min-h-8">
                  <input type="checkbox" checked={room.askToPush} disabled={Boolean(pushBusy)}
                    onChange={(event) => void changePushApproval("setting", { action: "push_setting", enabled: event.target.checked })} />
                  Ask to push
                </label>
              </div>
              {(room.pushRequests ?? []).filter(({ status }) => status === "pending").map((request) => (
                <div key={request.id} className="mt-2 border-t border-border-subtle pt-2 text-[12px] text-secondary">
                  <p><strong className="text-primary">{names[request.actor] ?? request.actor}</strong> needs your approval
                    {" · "}<a href={request.pr ?? request.url} target="_blank" rel="noreferrer" className={messageLinkStyle}>
                      {(request.pr ? "PR #" : "#") + (request.pr ?? request.url).split("/").at(-1)}
                    </a>
                  </p>
                  <p className="mt-1 break-all"><code>{request.commit.slice(0, 9)}</code> · {request.branch}</p>
                  <button type="button" disabled={Boolean(pushBusy)} className="app-button-primary mt-2 min-h-11 sm:min-h-8"
                    onClick={() => void changePushApproval(request.id, { action: "approve_push", id: request.id })}>
                    {pushBusy === request.id ? "Approving…" : "Approve push"}
                  </button>
                </div>
              ))}
              {pushError && <p role="alert" className="mt-2 text-[12px] text-red-700 dark:text-red-300">{pushError}</p>}
            </section>}
              queueControls={(
                <WorkQueue items={room.queue ?? []} names={names} agents={agents.filter(({ provider, parent }) => provider && !parent)} onAdd={async (url, lead) => {
                  const next = await requestRoom<Room>(token, { action: "request_ticket_pickup", url, lead });
                  setRoom(next);
                  selectTicket(next.queue?.find((ticket) => ticket.url.toLowerCase() === url.replace(/\/$/, "").toLowerCase())?.url);
                }} onRelease={async (url) => {
                  setRoom(await requestRoom<Room>(token, { action: "queue_release", url }));
                }} onRemove={async (url) => {
                  setRoom(await requestRoom<Room>(token, { action: "queue_remove", url }));
                }} />
              )}
              onManageAgents={openAgentSettings}
              scrum={<ScrumProgress activity={room.activity ?? []} queue={queue} pulls={room.scrumPulls} />}
            />
          </div>}
        </div>
      )}
    </main>
  );
}
