import { useState, type FormEvent } from "react";
import type { WorkItem } from "./IssueRoomWork";

export function IssueRoomTicketAction({ ticket, agents, reviewThreads, followUp = false, onSend }: {
  ticket: WorkItem;
  agents: { actor: string; name: string }[];
  reviewThreads: { actor: string; status: "running" | "done" | "failed"; error?: string }[];
  followUp?: boolean;
  onSend: (actor: string) => Promise<void>;
}) {
  const [selection, setSelection] = useState("");
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "sent" | "error"; text: string }>();
  const fixing = followUp || ticket.audit?.status === "changes";
  const reviewing = ticket.state === "review" && !fixing;
  const actor = agents.find((agent) => agent.actor === selection)?.actor
    ?? agents.find((agent) => agent.actor === (followUp ? ticket.reviewFix?.actor ?? ticket.owner : ticket.reviewer))?.actor
    ?? agents[0]?.actor ?? "";
  const reviewThread = reviewing ? reviewThreads.find((entry) => entry.actor === actor) : undefined;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!actor || pending || reviewThread?.status === "running" || feedback?.kind === "sent") return;
    setPending(true);
    setFeedback(undefined);
    try {
      await onSend(actor);
      if (!reviewing && !fixing) setFeedback({ kind: "sent", text: "Starting the issue chat." });
    } catch (error) {
      setFeedback({ kind: "error", text: error instanceof Error ? error.message : "Could not send the request." });
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="mt-2.5 space-y-1.5">
      {agents.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={reviewing ? "Reviewer" : "Agent"} value={actor}
            onChange={(event) => { setSelection(event.target.value); setFeedback(undefined); }}
            disabled={pending} className="app-input max-w-full min-h-11 sm:min-h-8">
            {agents.map((agent) => <option key={agent.actor} value={agent.actor}>{agent.name}</option>)}
          </select>
          <button type="submit" disabled={!actor || pending || reviewThread?.status === "running" || feedback?.kind === "sent"} className="app-button-primary min-h-11 sm:min-h-8">
            {pending ? "Sending…" : reviewThread?.status === "running" ? "Review running"
              : followUp ? "Send back to developer" : fixing ? "Assign fixes" : ticket.state === "working" ? "Retry fix"
                : ticket.audit ? (ticket.audit.status === "blocked" ? "Retry audit" : "Request audit")
                : reviewThread?.status === "failed" ? "Retry review" : reviewing ? "Request review" : "Start chat"}
          </button>
        </div>
      ) : <p className="text-[12px] text-secondary">{reviewing ? "Connect a peer agent to request review." : "Connect an agent to start this ticket."}</p>}
      {feedback && <p role={feedback.kind === "error" ? "alert" : "status"} className="text-[12px] text-secondary">{feedback.text}</p>}
    </form>
  );
}
