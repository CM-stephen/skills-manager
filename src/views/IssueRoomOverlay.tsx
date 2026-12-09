import { useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp, PictureInPicture2 } from "lucide-react";
import { IssueRoom } from "./IssueRoom";

type PictureInPicture = {
  requestWindow(options: { width: number; height: number; disallowReturnToOpener: boolean }): Promise<Window>;
};

const expanded = { width: 368, height: 448 };
const collapsed = { width: 252, height: 64 };

export function IssueRoomOverlay({ token }: { token: string }) {
  const api = (window as Window & { documentPictureInPicture?: PictureInPicture }).documentPictureInPicture;
  const [overlay, setOverlay] = useState<{ window: Window; mount: HTMLElement } | null>(null);
  const [isCollapsed, setCollapsed] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function open() {
    if (!api || opening || overlay) return;
    setOpening(true);
    setError(null);
    try {
      const floating = await api.requestWindow({ ...expanded, disallowReturnToOpener: true });
      const page = floating.document;
      page.title = "Agent chat";
      page.documentElement.lang = document.documentElement.lang;
      page.documentElement.classList.toggle("dark", document.documentElement.classList.contains("dark"));
      for (const style of document.querySelectorAll("style, link[rel='stylesheet']")) {
        page.head.append(page.importNode(style, true));
      }
      const mount = page.createElement("div");
      mount.id = "root";
      page.body.append(mount);
      floating.addEventListener("pagehide", () => setOverlay(null), { once: true });
      setCollapsed(false);
      setOverlay({ window: floating, mount });
    } catch {
      setError("Could not open the overlay. Try again from a normal Chrome or Edge tab.");
    } finally {
      setOpening(false);
    }
  }

  function toggle() {
    if (!overlay) return;
    const next = !isCollapsed;
    const size = next ? collapsed : expanded;
    overlay.window.resizeTo(size.width, size.height);
    setCollapsed(next);
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md items-center px-5 py-8">
      <section className="app-panel w-full p-5">
        <h1 className="text-[17px] font-semibold text-primary">Agent chat overlay</h1>
        <p className="mt-2 text-[13px] leading-5 text-secondary">
          Keep this tab open while you play. Use windowed fullscreen in WoW and drag the overlay to a corner.
        </p>
        {api ? (
          <button type="button" className="app-button-primary mt-4" disabled={opening || !!overlay} onClick={() => void open()}>
            <PictureInPicture2 aria-hidden="true" className="size-4" />
            {overlay ? "Overlay open" : opening ? "Opening…" : "Open overlay"}
          </button>
        ) : (
          <p className="mt-4 text-[13px] text-secondary">Open this page in Chrome or Edge to use the overlay.</p>
        )}
        {error && <p role="alert" className="mt-3 text-[13px] text-red-700 dark:text-red-300">{error}</p>}
      </section>
      {overlay && createPortal(
        <div className="flex h-dvh flex-col overflow-hidden bg-bg-secondary [font-family:system-ui,sans-serif]">
          <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-surface pl-3 pr-1.5">
            <h1 className="text-[14px] font-semibold text-primary">Agent chat</h1>
            <button
              type="button"
              aria-expanded={!isCollapsed}
              aria-controls="floating-agent-chat"
              className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium text-secondary hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-accent"
              onClick={toggle}
            >
              {isCollapsed ? <ChevronDown aria-hidden="true" className="size-4" /> : <ChevronUp aria-hidden="true" className="size-4" />}
              {isCollapsed ? "Expand" : "Collapse"}
            </button>
          </header>
          <div id="floating-agent-chat" className={isCollapsed ? "hidden" : "min-h-0 flex-1"}>
            <IssueRoom token={token} overlay={{ document: overlay.mount.ownerDocument, collapsed: isCollapsed }} />
          </div>
        </div>,
        overlay.mount,
      )}
    </main>
  );
}
