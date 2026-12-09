import { expect, it } from "vitest";
import { messagesForTicket, messagesForTicketThread } from "./issueRoomTicket";

it("includes matching issue and PR messages and their replies without mixing unrelated activity", () => {
  const ticket = { url: "https://github.com/example/repo/issues/42", label: "#42", pr: "https://github.com/example/repo/pull/99", state: "review" as const, owner: "codex" };
  const messages = [
    { seq: 1, text: "Queued https://github.com/example/repo/issues/42" },
    { seq: 2, text: "Please review PR #99" },
    { seq: 3, text: "Tests passed", replyTo: 2 },
    { seq: 4, text: "Unrelated https://github.com/other/repo/pull/99" },
    { seq: 5, text: "Unrelated issue #99" },
    { seq: 6, text: "Codex owns42 and will follow up" },
    { seq: 7, text: "Unrelated #420" },
    { seq: 8, text: "Unrelated https://github.com/example/repo/pull/42" },
  ];
  expect(messagesForTicket(messages, ticket).map(({ seq }) => seq)).toEqual([1, 2, 3, 6]);
});

it("shows review requests and their replies separately from implementation updates", () => {
  const ticket = { url: "https://github.com/example/repo/issues/42", label: "#42", pr: "https://github.com/example/repo/pull/99", state: "review" as const, owner: "codex" };
  const messages = [
    { seq: 1, text: "Implemented the fix", issueUrl: ticket.url },
    { seq: 2, text: "Review PR #99", issueUrl: ticket.url, kind: "review" },
    { seq: 3, text: "One finding", replyTo: 2 },
    { seq: 4, text: "Internal review discussion", issueUrl: ticket.url, thread: "review" as const },
    { seq: 5, text: "General update also mentions PR #99" },
  ];
  expect(messagesForTicketThread(messages, ticket, true).map(({ seq }) => seq)).toEqual([2, 3, 4]);
  expect(messagesForTicketThread(messages, ticket, false).map(({ seq }) => seq)).toEqual([1, 5]);
});

it("keeps explicit thread ownership when a message mentions another ticket", () => {
  const ticket = { url: "https://github.com/example/repo/issues/42", label: "#42", state: "working" as const, owner: "codex" };
  const other = "https://github.com/example/repo/issues/70";
  const messages = [
    { seq: 1, text: "Investigate issue #70", issueUrl: ticket.url },
    { seq: 2, text: "Will do", replyTo: 1 },
    { seq: 3, text: "Mentions issue #42", issueUrl: other },
    { seq: 4, text: "Old update for issue #42" },
  ];
  expect(messagesForTicket(messages, ticket).map(({ seq }) => seq)).toEqual([1, 2, 4]);
});
