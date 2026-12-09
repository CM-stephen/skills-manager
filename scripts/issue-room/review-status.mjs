export function reviewVerdict(text = "") {
  const heading = text.trimStart().split(/\r?\n/, 1)[0].replaceAll("*", "");
  if (/^REVIEW:\s*BLOCKED\b/i.test(heading) || /^Verdict:\s*Changes required before merge\./i.test(heading) && /\*\*CI blocker\b/i.test(text)) return "blocked";
  if (/^(?:REVIEW:\s*CHANGES|Verdict:\s*Changes (?:requested|required))\b/i.test(heading)) return "changes";
  if (/^(?:REVIEW:\s*PASS|Verdict:\s*Approved)\b/i.test(heading)) return "approved";
  return undefined;
}

export function pullReviewStatus(ticket, thread, pull) {
  if (!ticket.pr || ticket.state !== "review") return undefined;
  if (pull && /^(?:FAILURE|ERROR)$/.test(pull.checks ?? "")) return "ci";
  if (thread?.status === "running" && thread.revision === ticket.review?.commit &&
      (!pull || pull.head === thread.revision)) return "running";
  if (pull && ticket.review?.commit && pull.head !== ticket.review.commit) return "outdated";
  if (ticket.review?.verdict === "changes" || thread?.verdict === "changes" || (pull?.reviewDecision === "CHANGES_REQUESTED" && !pull.awaitingReReview)) return "changes";
  if (thread?.verdict === "blocked" || thread?.status === "failed") {
    if (pull?.checks === "SUCCESS" && thread?.findings?.includes("**CI blocker")) return "recheck";
    return "blocked";
  }
  if (ticket.review?.verdict === "approved" || thread?.verdict === "approved") return "approved";
  if (thread?.status === "done") return "unverified";
  return undefined;
}

export function peerFixOutcome(verdict) {
  return { status: verdict === "approved" ? "approved" : verdict === "changes" ? "changes_requested" : "review_blocked" };
}

export function canRetrySavedReview(fix, review) {
  return Boolean(fix?.commit && (fix.status === "review_blocked" ||
    (["done", "failed"].includes(fix.status) && review?.revision === fix.commit && review.status === "failed" && review.verdict !== "changes")));
}

export function reviewBlocker(text) {
  if (!text) return undefined;
  const paragraphs = text.split(/\r?\n\s*\r?\n/).map((part) => part.trim()).filter(Boolean);
  const actionable = paragraphs.findLast((part) => /\b(?:remains? (?:blocked|unverified|unrun)|could not (?:run|verify|load)|approval is blocked|(?:checks?|coverage) (?:were|was) denied)\b/i.test(part));
  const detail = actionable ?? paragraphs.find((part) => !/^(?:(?:AUDIT|REVIEW|FIX):|FILE:|#)/i.test(part));
  const summary = detail?.replace(/\s+/g, " ");
  return summary && (summary.length > 420 ? summary.slice(0, 417).replace(/\s+\S*$/, "") + "…" : summary);
}

export function ticketRunNotice({ running, lastActivityAt, error, now = Date.now() }) {
  if (error && /\bsession limit\b|\busage limit\b|rate.limit|quota exceeded|out of credits/i.test(error)) {
    return { label: "Usage capped", detail: error };
  }
  if (error && /\btimed out\b|\btimeout\b|\bdeadline exceeded\b/i.test(error)) {
    return { label: "Timed out", detail: error };
  }
  if (error && /\blocal (?:command )?runtime (?:failed|was unavailable)\b|\bcommand runner failed to start\b|\bruntime provisioning service (?:is|was) unavailable\b/i.test(error)) {
    return { label: "Runtime blocked", detail: error };
  }
  if (running && Number.isFinite(lastActivityAt) && now - lastActivityAt >= 120000) {
    return { label: "No recent activity", detail: "The agent has sent no activity for at least 2 minutes. The run is still open." };
  }
  return undefined;
}
