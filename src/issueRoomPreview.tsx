import { createRoot } from "react-dom/client";
import { ThemeProvider } from "./context/ThemeContext";
import { IssueRoom } from "./views/IssueRoom";
import { IssueRoomOverlay } from "./views/IssueRoomOverlay";
import "./index.css";

declare global {
  interface Window {
    issueRoomPreview: { token: string; invites?: Record<string, string> };
  }
}

const { token, invites } = window.issueRoomPreview;
const showOverlay = new URLSearchParams(window.location.search).get("overlay") === "1";

createRoot(document.getElementById("root")!).render(
  <ThemeProvider>
    {showOverlay ? <IssueRoomOverlay token={token} /> : (
      <div className="h-dvh overflow-y-auto [scrollbar-color:var(--color-border)_transparent] [scrollbar-width:thin]">
        <IssueRoom token={token} invites={invites} />
      </div>
    )}
  </ThemeProvider>,
);
