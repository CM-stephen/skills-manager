import { Children, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Copy, ExternalLink, Plus, Reply, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { useRoomChime } from "../hooks/useRoomChime";
import { mentionedRoomRecipient, unknownRoomMention, type RoomRecipient } from "../lib/issueRoomRouting";
import { PullRequestProgress, ScrumProgress, type RoomActivity } from "./IssueRoomProgress";
import { IssueRoomWork, type WorkItem } from "./IssueRoomWork";

type State = "offline" | "working" | "waiting" | "review" | "done";
type Activity = "idle" | "thinking" | "working" | "blocked";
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
type Message = { seq: number; from: string; to: RoomRecipient; kind: "message" | "question" | "review" | "result"; state?: WorkItem["state"]; text: string; timestamp: string; fetchedBy?: string[]; replyTo?: number };
type Room = {
  issue: { url: string; label: string; kind: string } | null;
  roster: Participant[];
  messages: Message[];
  invites?: Record<string, string>;
  queue?: WorkItem[];
  issueTitles?: Record<string, string>;
  activity?: RoomActivity[];
};

const roomViews = [
  { id: "work", label: "Work" },
  { id: "chat", label: "Chat" },
  { id: "pulls", label: "Pull requests" },
] as const;
type RoomView = typeof roomViews[number]["id"];

const defaultNames: Record<string, string> = { you: "You", codex: "Codex", claude: "Claude", all: "Everyone" };
const activityLabels = {
  idle: { label: "Idle", dot: "bg-zinc-500" },
  thinking: { label: "Thinking", dot: "bg-sky-500" },
  working: { label: "Working", dot: "bg-accent-light" },
  blocked: { label: "Blocked", dot: "bg-amber-500" },
  offline: { label: "Offline", dot: "bg-zinc-500" },
  connecting: { label: "Connecting", dot: "bg-zinc-500" },
  unknown: { label: "Activity unverified", dot: "bg-zinc-500" },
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
    : agent.connection === "waiting" ? "connecting" : agent.activity ?? "unknown";
  const { label, dot } = activityLabels[key];
  return <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-secondary">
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

function timeLabel(timestamp: string) {
  return new Date(timestamp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

const messageLinkStyle = "font-medium text-emerald-700 underline decoration-current/40 underline-offset-2 hover:decoration-current dark:text-emerald-300";

function mentionStyle(provider: Participant["provider"]) {
  return provider === "claude"
    ? "font-semibold text-violet-700 dark:text-violet-300"
    : "font-semibold text-sky-700 dark:text-sky-300";
}

function MessageText({ text, issueUrl, agents }: { text: string; issueUrl: string; agents: Participant[] }) {
  const repo = issueUrl.replace(/\/(?:issues|pull)\/\d+$/, "");
  function decorate(children: ReactNode) {
    return Children.map(children, (child) => {
      if (typeof child !== "string") return child;
      const references = /(?<![\w/])(?:(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/[1-9]\d*(?:[/?#][^\s<>()[\]]*)?)|(?:(PR|pull request|issue)\s+#([1-9]\d*)|([\w.-]+\/[\w.-]+)#([1-9]\d*)|#([1-9]\d*))\b)|(?<![\w@/])@([a-z][a-z0-9-]*)(?![\w-])/gi;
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
            <a key={match.index} href={href} target="_blank" rel="noreferrer" className={messageLinkStyle}>{label}</a>,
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
          a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noreferrer" className={messageLinkStyle}>{children}</a> : <>{children}</>,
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
}

function ReplyPreview({ source, name }: { source: Message; name: string }) {
  const firstLine = source.text.trim().split(/\r?\n/, 1)[0];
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

function WorkQueue({ items, names, onAdd, onRelease }: {
  items: WorkItem[];
  names: Record<string, string>;
  onAdd: (url: string) => Promise<void>;
  onRelease: (url: string) => Promise<void>;
}) {
  const [url, setUrl] = useState("");
  const [adding, setAdding] = useState(false);
  const [releasing, setReleasing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function addIssue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (adding || !url.trim()) return;
    setAdding(true);
    setError(null);
    try {
      await onAdd(url.trim());
      setUrl("");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not add the issue.");
    } finally {
      setAdding(false);
    }
  }

  async function releaseIssue(url: string) {
    if (releasing) return;
    setReleasing(url);
    setError(null);
    try {
      await onRelease(url);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not return the issue.");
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
            </li>
          ))}
        </ul>
      )}
      <details className="mt-2 border-t border-border-subtle pt-2">
        <summary className="min-h-11 cursor-pointer py-3 text-[13px] font-medium text-primary sm:min-h-8 sm:py-1.5">Add an issue</summary>
        <form onSubmit={addIssue} className="mt-1 space-y-2">
          <label htmlFor="room-queue-url" className="block text-[12px] text-muted">GitHub issue link</label>
          <input id="room-queue-url" type="url" required className="app-input w-full" value={url} onChange={(event) => { setUrl(event.target.value); setError(null); }} placeholder="https://github.com/…" />
          <button className="app-button-secondary w-full" disabled={adding || !url.trim()}>
            <Plus aria-hidden="true" className="size-4" /> {adding ? "Adding…" : "Add issue"}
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
  const [view, setView] = useState<RoomView>(overlay ? "chat" : "work");
  const [issueUrl, setIssueUrl] = useState("");
  const [draft, setDraft] = useState("");
  const [caret, setCaret] = useState<number | null>(null);
  const [activeOption, setActiveOption] = useState(0);
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const [recipient, setRecipient] = useState("all");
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
  const roomPage = useRef<HTMLElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const optionList = useRef<HTMLUListElement>(null);
  const replyFromWork = useRef(false);
  const nextMessageId = useRef<string | null>(null);
  const priorCount = useRef(0);
  const roster = (room?.roster ?? []).map((participant) => ({
    ...participant,
    name: participant.name ?? defaultNames[participant.actor] ?? participant.actor,
  }));
  const agents = roster.filter(({ actor }) => actor !== "you");
  const queue = room?.queue ?? [];
  const latestWork = [...queue].reverse();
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
    async function refresh() {
      try {
        const update = await requestRoom<Room>(token);
        if (active) {
          setRoom(update);
          setLoadError(null);
        }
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
    if (view !== "chat" || overlay?.collapsed) return;
    const count = room?.messages.length ?? 0;
    const area = transcript.current;
    if (area && count > priorCount.current && area.dataset.followLatest !== "false") {
      area.scrollTop = area.scrollHeight;
    }
    priorCount.current = count;
  }, [room?.messages.length, view, overlay?.collapsed]);

  useEffect(() => {
    if (!overlay) roomPage.current?.scrollIntoView({ block: "start" });
  }, [view, overlay]);

  useEffect(() => {
    if (view !== "chat" || !replyFromWork.current) return;
    replyFromWork.current = false;
    composer.current?.focus();
  }, [view]);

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

  async function postMessage(text: string, to: RoomRecipient, id: string, replyTo?: number) {
    const result = await requestRoom<Message>(token, { action: "post", kind: "message", to, text, id, replyTo });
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
        await postMessage(draft, target, nextMessageId.current, replySource?.seq);
        setDraft("");
        setReplySource(null);
        nextMessageId.current = null;
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  }

  async function copyInvite(actor: string) {
    const invitation = roomInvites[actor];
    if (!invitation) return;
    try {
      await navigator.clipboard.writeText(invitation);
      setCopied(actor);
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

  const agentStrip = (
    <ul aria-label="Agent activity" className={"flex shrink-0 gap-x-4 gap-y-1 text-[12px] " + (overlay
      ? "overflow-x-auto border-b border-border-subtle bg-surface px-3 py-1.5"
      : "mt-2 flex-wrap rounded-lg border border-border-subtle bg-surface px-3 py-2.5 sm:gap-x-6")}>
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

  return (
    <main ref={roomPage} className={overlay ? "flex h-full min-h-0 flex-col" : "mx-auto min-h-dvh w-full max-w-[1140px] px-4 py-5 sm:px-7"}>
      {!overlay && <header className="app-page-header flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <h1 className="app-page-title">Issue Room</h1>
        {room?.issue && (
          <a href={room.issue.url} target="_blank" rel="noreferrer" className="flex items-center gap-2 break-all text-[13px] text-accent-light hover:underline">
            {room.issue.label} <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
          </a>
        )}
      </header>}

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
      {!overlay && room && issue && (
        <div className="sticky top-0 z-20 mt-3 bg-background pb-2 pt-1">
          <nav aria-label="Room views" className="flex flex-wrap gap-2">
          {roomViews.map(({ id, label }) => (
            <button type="button" key={id} aria-pressed={id === view}
              className={"min-h-11 rounded-lg border px-3 py-1.5 text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-9 " +
                (id === view ? "border-border bg-surface text-primary" : "border-transparent text-muted hover:bg-surface-hover hover:text-primary")}
              onClick={() => setView(id)}>{label}</button>
          ))}
          </nav>
          {agentStrip}
        </div>
      )}
      {!overlay && room && issue && view === "work" && (
        <IssueRoomWork
          queue={queue} decisions={decisions} names={names} titles={room.issueTitles ?? {}}
          token={token} issueUrl={issue.url}
          onQueueIssue={async (url) => {
            setRoom(await requestRoom<Room>(token, { action: "queue_add", url }));
          }}
          renderQuestion={(text) => <MessageText text={text} issueUrl={issue.url} agents={agents} />}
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
            replyFromWork.current = true;
            setView("chat");
          }}
          queueControls={(
            <WorkQueue items={room.queue ?? []} names={names} onAdd={async (url) => {
              setRoom(await requestRoom<Room>(token, { action: "queue_add", url }));
            }} onRelease={async (url) => {
              setRoom(await requestRoom<Room>(token, { action: "queue_release", url }));
            }} />
          )}
          agentSettings={(
            <div aria-label="Participants">
              <ul className="mt-1 divide-y divide-border-subtle">
                {agents.map((agent) => {
                  const { actor, name, parent, task } = agent;
                  const active = latestWork.find((item) => item.owner === actor && (item.state === "working" || item.state === "waiting"));
                  const pr = pullRequestFor(actor);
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
              <p className="mt-2 text-[12px] leading-4 text-muted">Paste the invite into the chat you want to connect. It includes the room rules.</p>
            </div>
          )}
          scrum={<ScrumProgress activity={room.activity ?? []} messages={room.messages} names={names}
            renderMessage={(text) => <MessageText text={text} issueUrl={issue.url} agents={agents} />} />}
        />
      )}
      {room && issue && view === "pulls" && <PullRequestProgress token={token} agentNames={new Map(queue.flatMap(({ pr, owner }) =>
        pr && owner ? [[pr, names[owner] ?? owner] as const] : []))} />}
      {room && issue && (
        <div className={overlay ? "flex min-h-0 flex-1 flex-col" : view === "chat" ? "mt-4 min-w-0" : "hidden"}>
          {overlay && agentStrip}
          <section className={overlay ? "flex min-h-0 flex-1 flex-col bg-surface" : "app-panel min-w-0 self-start overflow-hidden [font-family:system-ui,sans-serif]"} aria-label="Issue conversation">
            <div ref={transcript} role="log" aria-label="Conversation" className={"overflow-y-auto [scrollbar-color:var(--color-border)_transparent] [scrollbar-width:thin] " + (overlay ? "min-h-0 flex-1 px-3 py-2" : "min-h-[112px] max-h-[44dvh] px-4 py-3 sm:min-h-[160px] sm:px-5 md:max-h-[min(55dvh,calc(100dvh-390px))]")} onScroll={(event) => {
              const area = event.currentTarget;
              area.dataset.followLatest = String(area.scrollHeight - area.scrollTop - area.clientHeight < 100);
            }}>
              {room.messages.length === 0 ? (
                <div className="py-2">
                  <h2 className="text-[14px] font-semibold text-primary">Start with a handoff</h2>
                  <p className="mt-1 max-w-[55ch] text-[13px] leading-5 text-muted">{overlay ? "Type a message or use @ to pick an agent." : "Invite Codex and Claude from their working chats. Then post a message to the room or address one agent directly."}</p>
                </div>
              ) : (
                <ol className="divide-y divide-border-subtle">
                  {room.messages.map((message) => {
                    const source = message.replyTo === undefined ? undefined : messagesBySequence.get(message.replyTo);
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
                          original?.focus({ preventScroll: true });
                          original?.scrollIntoView({ block: "nearest" });
                        }}>
                          <ReplyPreview source={source} name={names[source.from] ?? source.from} />
                        </button>
                      )}
                      <MessageText text={message.text} issueUrl={issue.url} agents={agents} />
                      {message.from === "you" && message.to !== "all" && (
                        <p className="mt-1.5 text-[12px] text-muted">
                          {typeof message.to === "string"
                            ? message.fetchedBy?.includes(message.to) ? "Fetched by " + displayTarget(message.to) : "In " + displayTarget(message.to) + "’s inbox"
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
                  <button className="app-button-primary focus-visible:ring-2 focus-visible:ring-accent" disabled={sending || !draft.trim() || Boolean(unknown || suggestedActor)}>
                    <ArrowUp aria-hidden="true" className="size-4" /> Send
                  </button>
                </div>
              </div>
            </form>
          </section>

        </div>
      )}
    </main>
  );
}
