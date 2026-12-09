import { useEffect, useRef, useState } from "react";
import { ExternalLink, X } from "lucide-react";

import { inspectableReference } from "../lib/issueRoomReference";

type Details = {
  title: string; state: string; author?: string; assignees?: string[];
  blockers?: { number: number; title: string; url: string }[]; checks?: string;
  review?: string; merge?: string; draft?: boolean; unresolved?: number; moreThreads?: boolean;
};

export function RoomInspector({ href, token, owner, update, onClose }: {
  href: string; token: string; owner?: string; update?: string; onClose: () => void;
}) {
  const [details, setDetails] = useState<Details>();
  const [failed, setFailed] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  const ref = inspectableReference(href);
  useEffect(() => {
    close.current?.focus({ preventScroll: true });
    close.current?.closest("aside")?.scrollIntoView({ block: "nearest" });
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/room/reference?url=" + encodeURIComponent(ref?.url ?? href), {
          headers: { Authorization: "Bearer " + token }, signal: controller.signal,
        });
        if (!response.ok) throw new Error("GitHub details unavailable");
        setDetails(await response.json());
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [href, ref?.url, token]);

  const fields = [
    ["State", details?.draft ? "Draft" : details?.state],
    ["Room owner", owner],
    ["GitHub assignees", details?.assignees?.join(", ")],
    ["Author", details?.author],
    ["Checks", details?.checks],
    ["Review", details?.review],
    ["Merge", details?.merge],
    ["Unresolved threads", details?.unresolved === undefined ? undefined
      : details.moreThreads ? details.unresolved + " in first 30 threads" : String(details.unresolved)],
  ].filter(([, value]) => value);

  return <aside aria-label="GitHub inspector" className="app-panel fixed inset-x-3 bottom-3 z-30 max-h-[74dvh] min-w-0 space-y-3 overflow-y-auto p-4 shadow-lg lg:static lg:max-h-none lg:shadow-none"
    onKeyDown={(event) => { if (event.key === "Escape") onClose(); }}>
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-[13px] font-semibold text-primary">{ref?.label ?? "GitHub"}</h2>
      <button ref={close} type="button" className="app-button-secondary min-h-11 sm:min-h-8" aria-label="Close inspector" onClick={onClose}><X size={15} /></button>
    </div>
    {details ? <p className="break-words text-[14px] font-semibold text-primary">{details.title}</p>
      : <p role="status" className="text-[13px] text-muted">{failed ? "GitHub details unavailable." : "Loading GitHub details…"}</p>}
    {!!fields.length && <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[12px]">
      {fields.map(([label, value]) => <div key={label} className="contents"><dt className="text-muted">{label}</dt><dd className="break-words text-secondary">{value?.replaceAll("_", " ").toLowerCase()}</dd></div>)}
    </dl>}
    {!!details?.blockers?.length && <ul className="space-y-1 text-[12px] text-secondary">
      {details.blockers.map(({ url, number, title }) => <li key={url}><a href={url} target="_blank" rel="noreferrer" className="underline">Blocked by #{number} {title}</a></li>)}
    </ul>}
    {update && <div className="border-t border-border-subtle pt-2"><p className="text-[12px] font-medium text-primary">Latest room update</p><p className="mt-1 break-words text-[12px] text-secondary">{update}</p></div>}
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[13px] text-accent-light underline">Open on GitHub <ExternalLink size={12} /></a>
  </aside>;
}

export type RoomJump = { key: string; label: string; hint: string; select: () => void };

export function RoomQuickJump({ entries, onClose }: { entries: RoomJump[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const matches = entries.filter(({ label, hint }) => query.toLowerCase().trim().split(/\s+/)
    .every((term) => (label + " " + hint).toLowerCase().includes(term))).slice(0, 12);
  const selected = Math.min(index, matches.length - 1);
  useEffect(() => { dialog.current?.showModal(); input.current?.focus(); }, []);

  function choose(entry: RoomJump) {
    dialog.current?.close();
    onClose();
    requestAnimationFrame(entry.select);
  }

  return <dialog ref={dialog} aria-label="Quick jump" onCancel={(event) => { event.preventDefault(); onClose(); }}
    className="app-panel mx-auto mt-[12dvh] w-[min(560px,calc(100%-2rem))] p-3 text-primary backdrop:bg-black/60">
    <div className="flex items-center gap-2">
      <input ref={input} aria-label="Find an issue, pull request, agent, or question" value={query} onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
        placeholder="Find an issue, PR, agent, or question" className="app-input min-w-0 flex-1" onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (matches.length) setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length);
          }
          if (event.key === "Enter" && matches[selected]) { event.preventDefault(); choose(matches[selected]); }
        }} />
      <button type="button" className="app-button-secondary min-h-11" aria-label="Close quick jump" onClick={onClose}><X size={16} /></button>
    </div>
    <ul className="mt-2 max-h-[55dvh] overflow-y-auto">
      {matches.map((entry, position) => <li key={entry.key}><button type="button" onClick={() => choose(entry)}
        className={"block min-h-11 w-full rounded-md px-3 py-2 text-left text-[13px] hover:bg-surface-hover " + (position === selected ? "bg-surface-hover" : "")}>
        <span className="block truncate font-medium">{entry.label}</span><span className="block truncate text-[12px] text-muted">{entry.hint}</span>
      </button></li>)}
    </ul>
    {!matches.length && <p className="px-3 py-3 text-[13px] text-muted" role="status">No matches in this room.</p>}
  </dialog>;
}
