import { Bot, Plug, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

type Provider = "claude" | "codex";
type SavedChat = { id: string; title?: string; cwd: string };
type Result = { chats: SavedChat[]; signInRequired?: boolean } | { error: string };
type ProviderState = { summary: string; connected: boolean };

const labels: Record<Provider, string> = { claude: "Claude Code", codex: "Codex" };

function isSavedChat(value: unknown): value is SavedChat {
  return typeof value === "object" && value !== null
    && "id" in value && typeof value.id === "string"
    && "cwd" in value && typeof value.cwd === "string"
    && (!("title" in value) || typeof value.title === "string");
}

export function IssueRoomAgentPicker({ token, providers, available, advanced, onClose, onConnect }: {
  token: string;
  providers: Record<Provider, ProviderState>;
  available?: boolean;
  advanced: ReactNode;
  onClose: () => void;
  onConnect: (provider: Provider, sessionId: string, name: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fetchId = useRef(0);
  const [provider, setProvider] = useState<Provider>();
  const [results, setResults] = useState<Partial<Record<Provider, Result>>>({});
  const [selection, setSelection] = useState("");
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const current = provider ? results[provider] : undefined;
  const chats = current && "chats" in current ? current.chats : [];

  useEffect(() => {
    const panel = dialog.current;
    panel?.showModal();
    return () => panel?.close();
  }, []);

  async function choose(next: Provider) {
    const request = ++fetchId.current;
    setProvider(next);
    setSelection("");
    setName("");
    setNotice("");
    setError("");
    setLoading(true);
    try {
      const response = await fetch("/api/room/agent-sessions?provider=" + next, {
        headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(15000),
      });
      const data: unknown = await response.json();
      if (!response.ok) {
        throw new Error(data && typeof data === "object" && "error" in data && typeof data.error === "string"
          ? data.error : "Could not read your saved chats.");
      }
      if (!data || typeof data !== "object" || !("sessions" in data) || !Array.isArray(data.sessions)
        || !data.sessions.every(isSavedChat)) throw new Error("The room returned an invalid chat list.");
      const signInRequired = "signInRequired" in data && data.signInRequired === true;
      if (request === fetchId.current) setResults((previous) => ({ ...previous, [next]: { chats: data.sessions as SavedChat[], signInRequired } }));
    } catch (caught) {
      if (request === fetchId.current) setResults((previous) => ({ ...previous, [next]: {
        error: caught instanceof Error ? caught.message : "Could not read your saved chats.",
      } }));
    } finally {
      if (request === fetchId.current) setLoading(false);
    }
  }

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!provider || !selection || !name.trim() || connecting) return;
    setConnecting(true);
    setError("");
    setNotice("");
    try {
      await onConnect(provider, selection, name.trim());
      setResults((previous) => ({ ...previous, [provider]: { chats: chats.filter(({ id }) => id !== selection) } }));
      setSelection("");
      setNotice(name.trim() + " is ready in the chat recipient list.");
      setName("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not connect this chat.");
    } finally {
      setConnecting(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="agent-connect-title" aria-describedby="agent-connect-description"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="app-panel m-auto max-h-[calc(100dvh-2rem)] w-[min(540px,calc(100%-2rem))] overflow-y-auto p-0 text-primary shadow-2xl backdrop:bg-black/65">
      <div className="flex items-start justify-between gap-4 border-b border-border-subtle px-4 py-3 sm:px-5">
        <div>
          <h2 id="agent-connect-title" className="text-[17px] font-semibold">Connect agents</h2>
          <p id="agent-connect-description" className="mt-1 text-[13px] text-secondary">Choose a provider and pick a saved chat.</p>
        </div>
        <button type="button" aria-label="Close connections" className="app-button-secondary min-h-11 shrink-0 px-2.5 sm:min-h-8" onClick={onClose}>
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>
      <div className="space-y-4 px-4 py-4 sm:px-5">
        {available && <div role="group" aria-label="Choose a provider" className="grid grid-cols-2 gap-2">
          {(["codex", "claude"] as const).map((item) => (
            <button type="button" key={item} aria-pressed={provider === item} onClick={() => void choose(item)} disabled={connecting}
              className={"min-w-0 rounded-lg border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-accent "
                + (provider === item ? "border-accent bg-surface-hover" : "border-border-subtle hover:bg-surface-hover")}>
              <span className="flex items-center gap-2 text-[14px] font-semibold">
                {item === "codex" ? <Bot aria-hidden="true" className="size-4 shrink-0" /> : <Plug aria-hidden="true" className="size-4 shrink-0" />}
                {labels[item]}
              </span>
              <span className="mt-1 flex items-start gap-1.5 text-[12px] text-secondary">
                <span aria-hidden="true" className={"mt-1.5 size-1.5 shrink-0 rounded-full " + (providers[item].connected ? "bg-accent-light" : "bg-zinc-500")} />
                {providers[item].summary}
              </span>
            </button>
          ))}
        </div>}
        {provider && <div className="min-w-0 space-y-3 border-t border-border-subtle pt-3">
          <h3 className="text-[14px] font-semibold">{labels[provider]} chats</h3>
          {loading ? <p role="status" className="text-[13px] text-secondary">Finding saved chats…</p> : current && "error" in current ? (
            <div className="space-y-2">
              <p role="alert" className="text-[13px] text-secondary">{current.error}</p>
              <button type="button" className="app-button-secondary min-h-11 sm:min-h-8" onClick={() => void choose(provider)}>Try again</button>
            </div>
          ) : current?.signInRequired ? (
            <div className="space-y-2">
              <p className="text-[13px] text-secondary">Sign in to Claude Code, then check again to connect a saved chat.</p>
              <button type="button" className="app-button-secondary min-h-11 sm:min-h-8" onClick={() => void choose(provider)}>Check again</button>
            </div>
          ) : chats.length ? (
            <form className="space-y-3" onSubmit={(event) => void connect(event)}>
              <label className="block text-[13px] text-secondary">
                Saved chat
                <select className="app-input mt-1 w-full" value={selection} onChange={(event) => setSelection(event.target.value)} disabled={connecting} required>
                  <option value="">Select a chat</option>
                  {chats.map(({ id, title, cwd }) => <option key={id} value={id}>{(title || "Untitled chat").slice(0, 80)} · {cwd.split(/[\\/]/).at(-1)}</option>)}
                </select>
              </label>
              <label className="block text-[13px] text-secondary">
                Name in Issue Room
                <input className="app-input mt-1 w-full" value={name} placeholder={labels[provider] + " mobile"} maxLength={32}
                  onChange={(event) => setName(event.target.value)} disabled={connecting} required />
              </label>
              <p className="text-[12px] text-muted">Finish the active turn and close the original chat before connecting it here.</p>
              <div className="flex justify-end">
                <button type="submit" className="app-button-primary min-h-11 sm:min-h-9" disabled={connecting || !selection || !name.trim()}>
                  {connecting ? "Connecting…" : "Connect chat"}
                </button>
              </div>
            </form>
          ) : <p className="text-[13px] text-secondary">No available local chats. Start a chat in {labels[provider]} and check again.</p>}
          {!loading && current && "chats" in current && !current.signInRequired && !chats.length && (
            <button type="button" className="app-button-secondary min-h-11 sm:min-h-8" onClick={() => void choose(provider)}>Check again</button>
          )}
          {error && <p role="alert" className="text-[13px] text-red-700 dark:text-red-300">{error}</p>}
          {notice && <p role="status" className="text-[13px] text-secondary">{notice}</p>}
        </div>}
        <details className="border-t border-border-subtle pt-2">
          <summary className="min-h-11 cursor-pointer py-2 text-[13px] font-medium text-secondary sm:min-h-8">Connected chats and manual setup</summary>
          {advanced}
        </details>
      </div>
    </dialog>
  );
}
