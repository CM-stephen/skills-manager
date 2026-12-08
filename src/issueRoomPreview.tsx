import { createRoot } from "react-dom/client";
import { ThemeProvider } from "./context/ThemeContext";
import { IssueRoom } from "./views/IssueRoom";
import "./index.css";

declare global {
  interface Window {
    issueRoomPreview: { token: string; invites?: Record<string, string> };
  }
}

const { token, invites } = window.issueRoomPreview;

createRoot(document.getElementById("root")!).render(
  <ThemeProvider>
    <IssueRoom token={token} invites={invites} />
  </ThemeProvider>,
);
