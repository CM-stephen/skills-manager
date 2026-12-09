import type { WorkItem } from "../views/IssueRoomWork";

type TicketMessage = { seq: number; text: string; replyTo?: number; issueUrl?: string; thread?: "review"; kind?: string; from?: string; to?: string | string[] };

function numberOf(url: string) {
  return url.match(/\/(?:issues|pull)\/([1-9]\d*)$/i)?.[1];
}

export function messagesForTicket<T extends TicketMessage>(messages: T[], ticket: WorkItem): T[] {
  const issue = numberOf(ticket.url);
  const pull = ticket.pr ? numberOf(ticket.pr) : undefined;
  const repo = new URL(ticket.url).pathname.split("/").slice(1, 3).join("/").toLowerCase();
  const matchesReference = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/([1-9]\d*)\b|(?<![\w/])(?:([\w.-]+\/[\w.-]+)#([1-9]\d*)|(?:(pull request|issue|pr)\s*#?\s*|#)([1-9]\d*)\b|(?:owns|working on|claimed|queued)\s*#?\s*([1-9]\d*)\b)/gi;
  const selected = new Set<number>();
  return messages.filter(({ seq, text, replyTo, issueUrl }) => {
    if (issueUrl) {
      if (issueUrl.toLowerCase() !== ticket.url.toLowerCase()) return false;
      selected.add(seq);
      return true;
    }
    const related = (replyTo !== undefined && selected.has(replyTo)) || [...text.matchAll(matchesReference)]
      .some(([, urlRepo, urlKind, urlNumber, namedRepo, namedNumber, shortKind, shortNumber, taskNumber]) => {
        if (urlRepo) return urlRepo.toLowerCase() === repo && urlNumber === (urlKind.toLowerCase() === "pull" ? pull : issue);
        if (namedRepo) return namedRepo.toLowerCase() === repo && (namedNumber === issue || namedNumber === pull);
        if (shortKind) return shortNumber === (shortKind.toLowerCase() === "issue" ? issue : pull);
        return [issue, pull].some((number) => number && number === (shortNumber ?? taskNumber));
      });
    if (related) selected.add(seq);
    return related;
  });
}

export const ticketStatus: Record<WorkItem["state"], string> = {
  queued: "Queued",
  working: "In progress",
  review: "In review",
  waiting: "Blocked",
  done: "Done",
};

export function messagesForTicketThread<T extends TicketMessage>(messages: T[], ticket: WorkItem, reviewing: boolean, reviewer?: string): T[] {
  const related = messagesForTicket(messages, ticket);
  const reviewMessages = new Set<number>();
  const reviewerMessages = new Set<number>();
  for (const message of related) {
    if (message.thread === "review" || (message.issueUrl && message.kind === "review")
      || (message.replyTo !== undefined && reviewMessages.has(message.replyTo))) {
      reviewMessages.add(message.seq);
      if (!reviewer || message.from === reviewer || [message.to].flat().includes(reviewer)
        || (message.replyTo !== undefined && reviewerMessages.has(message.replyTo))) reviewerMessages.add(message.seq);
    }
  }
  return related.filter(({ seq }) => reviewing ? reviewerMessages.has(seq) : !reviewMessages.has(seq));
}
