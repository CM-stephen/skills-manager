import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mentionedRoomRecipient, unknownRoomMention } from "../../src/lib/issueRoomRouting.ts";

const states = ["working", "waiting", "review", "done"];
const MAX_MESSAGES = 5000;
const MAX_AGENTS = 12;
const workerRoles = new Set(["qa", "research", "review"]);
const initialRoster = [
  { actor: "you", name: "You", provider: null, state: "working" },
  { actor: "codex", name: "Codex", provider: "codex", state: "offline" },
  { actor: "claude", name: "Claude", provider: "claude", state: "offline" },
];

export function createIssueRoom(saved) {
  let issue = saved?.issue ?? null;
  const events = new EventEmitter();
  const messages = saved?.messages ?? [];
  const roster = new Map((saved?.roster ?? initialRoster).map(({ actor, name, provider, state, parent, task, issue }) => [
    actor,
    { actor, name: name ?? (actor === "you" ? "You" : actor === "codex" ? "Codex" : "Claude"), provider: provider ?? (actor === "you" ? null : actor), state, parent, task, issue },
  ]));
  const queue = saved?.queue ?? [];
  const removedIssues = new Set(saved?.removedIssues ?? []);
  const activity = saved?.activity ?? [];

  function recordActivity(actor, item, state = item.state, detail = item.detail) {
    activity.push({
      timestamp: new Date().toISOString(),
      actor,
      issueUrl: item.url,
      label: item.label,
      state,
      detail,
      pr: item.pr,
    });
  }

  function parseItem(input) {
    if (typeof input !== "string") throw new Error("Enter a GitHub issue or pull request URL.");
    let url;
    try { url = new URL(input.trim()); } catch { throw new Error("Enter a GitHub issue or pull request URL."); }
    const match = url.pathname.match(/^\/([\w.-]+)\/([\w.-]+)\/(issues|pull)\/(\d+)\/?$/);
    if (url.origin !== "https://github.com" || url.username || url.password || !match) {
      throw new Error("Use a github.com issue or pull request link.");
    }
    const canonical = url.origin + "/" + match.slice(1).join("/");
    return { url: canonical, label: match[1] + "/" + match[2] + " #" + match[4], kind: match[3], number: match[4], repo: match[1] + "/" + match[2] };
  }

  function setIssue(input) {
    const item = parseItem(input);
    if (issue && issue.url !== item.url) throw new Error("This room is already linked to a GitHub item.");
    issue = { url: item.url, label: item.label, kind: item.kind };
    events.emit("change");
    return issue;
  }

  function addParticipant(rawName, provider) {
    if (!issue) throw new Error("Link the GitHub issue first.");
    if (roster.size > MAX_AGENTS) throw new Error("This room already has 12 agent chats.");
    if (typeof rawName !== "string" || !["codex", "claude"].includes(provider)) throw new Error("Choose Codex or Claude and enter a chat name.");
    const name = rawName.trim().replace(/\s+/g, " ");
    const actor = name.toLowerCase().replace(/ +/g, "-");
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(actor) || actor.length < 2 || actor.length > 32) {
      throw new Error("Use 2–32 letters and numbers, with spaces or hyphens between words.");
    }
    if (roster.has(actor) || actor === "all" || actor === "everyone") throw new Error("That chat name is already in use or reserved.");
    const participant = { actor, name, provider, state: "offline" };
    roster.set(actor, participant);
    events.emit("change");
    return participant;
  }

  function removeUnusedParticipant(actor) {
    const participant = roster.get(actor);
    if (!participant?.provider || participant.parent || ["codex", "claude"].includes(actor)
      || queue.some((item) => item.owner === actor || item.reviewer === actor)
      || activity.some((entry) => entry.actor === actor)
      || [...roster.values()].some((entry) => entry.parent === actor)
      || messages.some((message) => message.from === actor || [message.to].flat().includes(actor))) {
      throw new Error("Only an extra chat with no room history or work can be removed.");
    }
    roster.delete(actor);
    events.emit("change");
  }

  function addIssue(input, { announce = true } = {}) {
    const item = parseItem(input);
    if (item.kind !== "issues" || !issue || item.repo.toLowerCase() !== parseItem(issue.url).repo.toLowerCase()) {
      throw new Error("Add an issue from this room’s GitHub repository.");
    }
    const existing = queue.find((entry) => entry.url.toLowerCase() === item.url.toLowerCase());
    if (existing) return existing;
    if (queue.length >= 100) throw new Error("This room already has 100 issues.");
    if (messages.length >= MAX_MESSAGES) throw new Error("This pilot room has reached its message limit.");
    const entry = { url: item.url, label: item.label, owner: null, state: "queued" };
    removedIssues.delete(item.url.toLowerCase());
    queue.push(entry);
    if (announce) recordActivity("you", entry);
    if (announce) update("you", {
      action: "post", kind: "message", id: randomUUID(), to: "all", issueUrl: entry.url,
      text: "Queued " + entry.url + "\nCheck the queue before acting. If you are free and the issue is still unclaimed, claim this issue by URL. "
        + "Reply to this message in Issue Room with whether you claimed it or why you are leaving it queued. Continue any work you already own.",
    }, true);
    return entry;
  }

  function queuedIssue(value) {
    const item = parseItem(value);
    return queue.find((entry) => entry.url.toLowerCase() === item.url.toLowerCase());
  }

  function claimIssue(actor, value, prePrAudit = false, dedicated = false) {
    const participant = roster.get(actor);
    if (!participant?.provider || participant.parent) throw new Error("Only a lead chat can claim an issue.");
    const active = queue.find((item) => item.owner === actor && ["working", "waiting"].includes(item.state));
    const item = value === undefined ? queue.find((entry) => entry.state === "queued") : queuedIssue(value);
    if (active && value === undefined) return active;
    if (item?.owner === actor && ["working", "waiting"].includes(item.state)) return item;
    if (active && !dedicated) throw new Error("Post a review handoff or finish your current issue before claiming another.");
    if (!item) throw new Error("There is no matching issue in the approved queue.");
    if (item.state !== "queued") throw new Error("That issue is already claimed.");
    item.owner = actor;
    item.state = "working";
    if (!item.pr && prePrAudit) item.prePrAudit = true;
    if (dedicated) item.dedicated = true;
    delete item.pickupRequestedBy;
    roster.set(actor, { ...participant, state: "working" });
    recordActivity(actor, item);
    events.emit("change");
    return item;
  }

  function updateWork(actor, { url, state, pr, detail }, verifiedHead, ownerBlocking = false) {
    const item = queuedIssue(url);
    if (!item || (item.owner !== actor && !ownerBlocking) || !states.includes(state) || item.state === "done") {
      throw new Error("Only the assigned lead can update an open issue.");
    }
    if (pr && !item.pr && item.prePrAudit && (item.audit?.status !== "passed" || item.audit.commit !== verifiedHead)) {
      throw new Error("The exact PR head must pass peer audit before linking a PR.");
    }
    if (!ownerBlocking && !item.dedicated && ["working", "waiting"].includes(state) && queue.some((entry) => entry !== item && entry.owner === actor && ["working", "waiting"].includes(entry.state))) {
      throw new Error("Finish or hand off your current issue first.");
    }
    let prUrl = item.pr;
    if (pr) {
      const candidate = parseItem(pr);
      if (candidate.kind !== "pull" || candidate.repo.toLowerCase() !== parseItem(item.url).repo.toLowerCase()) {
        throw new Error("Use a pull request from the same repository.");
      }
      prUrl = candidate.url;
    }
    if (state === "review" && !prUrl) throw new Error("Include the pull request when handing off work for review.");
    const detailText = typeof detail === "string" ? detail.trim().slice(0, 240) : item.detail;
    if (item.state === state && item.pr === prUrl && item.detail === detailText) return item;
    item.state = state;
    item.pr = prUrl;
    item.detail = detailText;
    if (!ownerBlocking && !queue.some((entry) => entry !== item && entry.owner === actor && ["working", "waiting"].includes(entry.state))) {
      roster.set(actor, { ...roster.get(actor), state });
    }
    recordActivity(actor, item);
    events.emit("change");
    return item;
  }

  function requestPickup(actor, { url, lead, id }) {
    const item = queuedIssue(url);
    if (actor !== "you" || item?.state !== "queued") throw new Error("Choose a queued ticket to request pickup.");
    if (item.pickupRequestedBy === lead) return item;
    update(actor, {
      action: "post", kind: "message", id, to: lead, issueUrl: item.url,
      text: "Pick up " + item.url + " when available. Check for existing work and blockers, then claim it in Issue Room before editing. Use the repository skills and checks. Submit the local commit and evidence with ready-audit before pushing or opening a PR.",
    });
    item.pickupRequestedBy = lead;
    return item;
  }

  function reconcilePullRequest(url, pull) {
    const item = queuedIssue(url);
    if (!item?.owner || item.state === "done" || (!item.pr && item.prePrAudit
      && (item.audit?.status !== "passed" || item.audit.commit !== pull.headRefOid))
      || (item.pr && item.pr.toLowerCase() !== pull.url.toLowerCase())) return false;
    const candidate = parseItem(pull.url);
    if (candidate.kind !== "pull" || candidate.repo.toLowerCase() !== parseItem(url).repo.toLowerCase()) return false;
    if (pull.state === "MERGED") {
      updateWork(item.owner, { url, pr: candidate.url, state: "done", detail: "Pull request merged on GitHub." }, pull.headRefOid);
      return true;
    }
    if (item.pr || pull.state !== "OPEN" || pull.isDraft) return false;
    updateWork(item.owner, { url, pr: candidate.url, state: "review", detail: "Open pull request linked from GitHub. Awaiting review." }, pull.headRefOid);
    return true;
  }

  function submitAudit(actor, { url, commit, detail, replaceBlocked = false }) {
    const item = queuedIssue(url);
    if (!item || item.owner !== actor || item.pr || (item.state !== "working" && !(replaceBlocked && item.state === "review" && ["blocked", "changes"].includes(item.audit?.status)))) throw new Error("Submit an in-progress ticket you own before opening a PR.");
    if (!/^[a-f0-9]{40}$/i.test(commit ?? "") || typeof detail !== "string" || !detail.trim()) throw new Error("Include the full commit SHA and self-audit results.");
    if (item.audit?.status === "fixing" && item.audit.requiresNewCommit !== false && item.audit.commit === commit.toLowerCase()) {
      throw new Error("Submit a new commit after addressing audit findings.");
    }
    item.audit = { commit: commit.toLowerCase(), status: "ready", checks: detail.trim().slice(0, 4000) };
    item.prePrAudit = true;
    delete item.reviewer;
    item.state = "review";
    item.detail = detail.trim().slice(0, 240);
    recordActivity(actor, item);
    return item;
  }

  function startAudit(url, reviewer, followUp) {
    const item = queuedIssue(url);
    if (!item?.audit || !["ready", "blocked"].includes(item.audit.status) || item.owner === reviewer || item.pr) {
      throw new Error("Choose a different agent to audit a ticket ready for review.");
    }
    const message = followUp ?? update("you", { action: "post", id: randomUUID(), kind: "review", to: reviewer,
      issueUrl: item.url, thread: "review", nativeReview: true,
      text: "Audit " + item.url + " at local commit " + item.audit.commit + ". Author checks: " + (item.audit.checks ?? item.detail).slice(0, 1800) }, true);
    item.reviewer = reviewer;
    item.audit.status = "running";
    return { item, message };
  }

  function finishAudit(url, commit, status, reviewer, findings) {
    const item = queuedIssue(url);
    if (item?.audit?.commit !== commit || item.audit.status !== "running" || item.reviewer !== reviewer) return;
    item.audit.status = status;
    if (findings) item.audit.findings = findings.slice(0, 4000);
    item.detail = { passed: "Peer audit passed. Ready to open a PR.", changes: "Audit found changes. Assign an agent to fix them.", blocked: "Audit could not finish. See the review thread." }[status];
    recordActivity(reviewer, item);
  }

  function assignAuditFix(url, lead, id, nativeReview = false) {
    const item = queuedIssue(url);
    if (item?.state !== "review" || !["changes", "blocked"].includes(item.audit?.status) || item.pr) throw new Error("This ticket does not need audit fixes.");
    if (!nativeReview && queue.some((entry) => entry.owner === lead && ["working", "waiting"].includes(entry.state))) throw new Error("That agent already owns active work.");
    const draft = item.audit.commit;
    if (!nativeReview) update("you", { action: "post", id, kind: "message", to: lead, issueUrl: item.url,
      text: "Fix the audit findings for " + item.url + " starting from local commit " + draft
        + ". Run the relevant skills and checks, then submit the new commit with ready-audit. Keep the work local until it passes."
        + (item.audit.findings ? "\n\nAudit findings:\n" + item.audit.findings : "") });
    item.owner = lead;
    if (nativeReview) item.dedicated = true;
    item.state = "working";
    item.audit = { ...item.audit, status: "fixing", requiresNewCommit: item.audit.status === "changes" };
    item.detail = "Assigned audit fixes.";
    recordActivity(lead, item);
    return item;
  }

  function releaseIssue(url, actor = "you", detail = "Returned to the queue.") {
    const item = queuedIssue(url);
    if (!item || !item.owner || !["working", "waiting"].includes(item.state)) throw new Error("Only claimed work that has not reached review can return to the queue.");
    item.owner = null;
    item.state = "queued";
    item.reviewer = undefined;
    item.review = undefined;
    item.detail = undefined;
    recordActivity(actor, item, "queued", detail);
    events.emit("change");
    return item;
  }

  function removeQueuedIssue(url, { hideSuggestion = true } = {}) {
    const item = queuedIssue(url);
    if (!item || item.state !== "queued" || item.owner) throw new Error("Return the ticket to the queue before removing it.");
    queue.splice(queue.indexOf(item), 1);
    if (hideSuggestion) removedIssues.add(item.url.toLowerCase());
    events.emit("change");
  }

  function handoffWork(actor, { url, pr, commit, detail }, reviewer, requestedBy = actor, nativeReview = false) {
    const item = queuedIssue(url);
    if (!item || item.owner !== actor || item.state === "done") throw new Error("Only the assigned lead can hand off an open issue.");
    const candidate = parseItem(pr);
    if (candidate.kind !== "pull" || candidate.repo.toLowerCase() !== parseItem(item.url).repo.toLowerCase()) {
      throw new Error("Use a pull request from the same repository.");
    }
    if (typeof commit !== "string" || !/^[a-f0-9]{40}$/i.test(commit)) throw new Error("Use the full 40-character commit SHA.");
    if (typeof detail !== "string" || !detail.trim() || detail.length > 1000) throw new Error("Summarize checks and review focus in 1 to 1,000 characters.");
    const lead = roster.get(reviewer);
    if (!lead?.provider || lead.parent || reviewer === actor) throw new Error("Connect another lead chat to review this pull request.");
    const revision = commit.toLowerCase();
    if (!item.pr && item.prePrAudit) {
      throw new Error("The exact local commit must pass peer audit before linking a PR. Link it with work after opening it.");
    }
    const id = "review-" + createHash("sha256").update(JSON.stringify([item.url, candidate.url, revision, reviewer, nativeReview])).digest("hex").slice(0, 32);
    const existing = messages.find((entry) => entry.id === id && entry.issueUrl === item.url);
    if (item.review?.commit === revision && item.review.pr === candidate.url && item.reviewer === reviewer
      && (!nativeReview || existing)) return item;
    if (messages.some((entry) => entry.id === id && entry.issueUrl === item.url)) {
      throw new Error("This reviewer already received a request for that commit.");
    }
    update(requestedBy, {
      action: "post", kind: "review", id, to: reviewer, issueUrl: item.url, thread: "review", nativeReview,
      text: "Review " + item.url + " in " + candidate.url + " at " + revision + ".\n\n" + detail.trim()
        + "\n\nPost an approved or changes verdict with the issue URL and this commit SHA.",
    }, true);
    item.reviewer = reviewer;
    item.review = { pr: candidate.url, commit: revision, ...(nativeReview ? { requestId: id } : {}) };
    return updateWork(actor, { url, pr: candidate.url, state: "review", detail: "Review requested at " + revision.slice(0, 9) + ". " + detail.trim() });
  }

  function recordVerdict(actor, { url, commit, verdict, detail }) {
    const item = queuedIssue(url);
    if (!item?.review || item.reviewer !== actor || item.state !== "review") throw new Error("Only the assigned reviewer can record a verdict for an active handoff.");
    if (typeof commit !== "string" || item.review.commit !== commit.toLowerCase() || item.review.pr !== item.pr) {
      throw new Error("Review the current commit before recording a verdict.");
    }
    if (!["approved", "changes"].includes(verdict) || typeof detail !== "string" || !detail.trim() || detail.length > 1000) {
      throw new Error("Choose approved or changes and explain the result in 1 to 1,000 characters.");
    }
    if (item.review.verdict === verdict && item.review.detail === detail.trim()) return item;
    const summary = verdict === "approved" ? "Approved in room. Waiting for checks and merge." : "Changes requested.";
    update(actor, {
      action: "post", kind: "result", id: randomUUID(), to: item.owner, issueUrl: item.url, thread: "review",
      text: [summary, item.url, item.pr, item.review.commit, detail.trim()].join("\n"),
    }, true);
    Object.assign(item.review, { verdict, detail: detail.trim() });
    item.detail = (summary + " " + detail.trim()).slice(0, 240);
    recordActivity(actor, item);
    events.emit("change");
    return item;
  }

  function yieldWork(actor, { url, detail }, nextLead) {
    const item = queuedIssue(url);
    if (!item || item.owner !== actor || !["working", "waiting"].includes(item.state)) {
      throw new Error("Only the assigned lead can release its active issue.");
    }
    if (item.pr) throw new Error("Hand off the open pull request before releasing this issue.");
    if (typeof detail !== "string" || !detail.trim() || detail.length > 1000) throw new Error("Explain where work stopped in 1 to 1,000 characters.");
    if (nextLead) {
      const participant = roster.get(nextLead);
      if (!participant?.provider || participant.parent || nextLead === actor) throw new Error("Choose another lead for the handoff.");
      update(actor, {
        action: "post", kind: "result", id: randomUUID(), to: nextLead,
        text: "Released " + item.url + " to the approved queue. Claim it before starting work.\n\n" + detail.trim(),
      }, true);
    }
    roster.set(actor, { ...roster.get(actor), state: "waiting" });
    return releaseIssue(url, actor, ("Released work. " + detail.trim()).slice(0, 240));
  }

  function addWorker(parent, role, task, url) {
    const issue = queuedIssue(url);
    const lead = roster.get(parent);
    if (!lead?.provider || lead.parent || !issue || issue.owner !== parent || issue.state === "done") {
      throw new Error("Delegate from a lead chat on an issue it owns in this room.");
    }
    if (!workerRoles.has(role) || typeof task !== "string" || !task.trim() || task.length > 2000) {
      throw new Error("Choose qa, research or review and describe the task in 1 to 2,000 characters.");
    }
    if ([...roster.values()].some((entry) => entry.parent === parent && entry.state === "working")) {
      throw new Error("This lead already has a worker running.");
    }
    if (roster.size > MAX_AGENTS) throw new Error("This room already has 12 agent chats.");
    const base = role + "-" + parseItem(issue.url).number;
    let actor = base;
    for (let suffix = 2; roster.has(actor); suffix++) actor = base + "-" + suffix;
    const worker = { actor, name: actor, provider: "codex", parent, task: task.trim(), issue: issue.url, state: "working" };
    roster.set(actor, worker);
    recordActivity(parent, issue, "working", "Delegated " + role + " to @" + actor + ".");
    events.emit("change");
    return worker;
  }

  function snapshot(after = 0, actor = "you") {
    return {
      issue,
      queue,
      removedIssues: [...removedIssues],
      activity,
      roster: [...roster.values()],
      messages: messages.filter((message) => message.seq > after && (
        actor === "you" || message.from === actor || message.to === "all" || [message.to].flat().includes(actor)
      )),
      cursor: messages.at(-1)?.seq ?? 0,
    };
  }

  function update(actor, change, workflowNotice = false) {
    if (!issue) throw new Error("Link the GitHub issue in Skills Manager first.");
    if (!roster.has(actor)) throw new Error("Unknown participant.");
    if (change.action === "status") {
      if (!states.includes(change.state)) throw new Error("Choose working, waiting, review or done.");
      roster.set(actor, { ...roster.get(actor), state: change.state });
      events.emit("change");
      return snapshot(0, actor);
    }
    if (change.action !== "post") throw new Error("Unknown room action.");
    const workerResult = change.kind === "result" && (workflowNotice || roster.get(actor).parent);
    if (!["message", "question", "review"].includes(change.kind) && !workerResult) throw new Error("Choose a message, question or review.");
    if (change.state !== undefined && (!states.includes(change.state) || change.kind !== "message" || change.to !== "all")) {
      throw new Error("Post status updates to the whole room with a valid status.");
    }
    const text = typeof change.text === "string" ? change.text.trim() : "";
    if (!text || text.length > 4000) throw new Error("Use 1 to 4,000 characters.");
    const rosterNames = [...roster.values()];
    const unknown = workerResult || workflowNotice ? undefined : unknownRoomMention(text, rosterNames);
    if (unknown) throw new Error("No chat is named @" + unknown + ".");
    const reply = change.replyTo === undefined ? undefined
      : snapshot(change.replyTo - 1, actor).messages.find((message) => message.seq === change.replyTo && message.from !== actor);
    if (change.replyTo !== undefined && (!reply || (change.kind !== "message" && !workerResult) || change.state !== undefined)) {
      throw new Error("Reply to a message you received in this room.");
    }
    const ticket = change.issueUrl === undefined ? undefined : queuedIssue(change.issueUrl);
    if (change.issueUrl !== undefined && !ticket) throw new Error("Choose a ticket in this room.");
    if (ticket && reply?.issueUrl && reply.issueUrl !== ticket.url) throw new Error("Reply in the original ticket.");
    const issueUrl = reply?.issueUrl ?? ticket?.url;
    if (change.thread !== undefined && (change.thread !== "review" || !issueUrl)) throw new Error("Choose a review thread for this ticket.");
    const thread = reply?.thread ?? (reply?.kind === "review" && reply.issueUrl ? "review" : change.thread);
    const broadcast = actor === "you" && change.kind === "message" && change.to === "all";
    const defaultRoute = broadcast ? rosterNames.filter((entry) => entry.provider && !entry.parent).map((entry) => entry.actor) : "all";
    const prior = messages.find((message) => message.from === actor && message.id === change.id);
    const route = reply?.from ?? (change.to === "all" && change.state === undefined
      ? mentionedRoomRecipient(text, rosterNames) ?? (broadcast && prior ? prior.to : defaultRoute) : change.to);
    const targets = Array.isArray(route) ? [...new Set(route)] : [route];
    if (!targets.length || targets.some((target) => target === actor || (target !== "all" && !roster.has(target))) || (targets.length > 1 && targets.includes("all"))) {
      throw new Error("Choose another participant or the room.");
    }
    const to = targets.length === 1 ? targets[0] : targets;
    if (change.delivery !== undefined && (change.delivery !== "steer" || actor !== "you" || change.kind !== "message"
      || targets.length !== 1 || to !== "codex" || roster.get(to)?.provider !== "codex")) {
      throw new Error("Steering is available only for the connected Codex chat.");
    }
    if (typeof change.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(change.id)) throw new Error("A message ID is required.");
    const previous = prior;
    if (previous) {
      if (previous.text !== text || JSON.stringify(previous.to) !== JSON.stringify(to) || previous.kind !== change.kind || previous.state !== change.state || previous.replyTo !== change.replyTo || previous.delivery !== change.delivery || previous.issueUrl !== issueUrl || previous.thread !== thread) throw new Error("That message ID already exists.");
      return previous;
    }
    if (messages.length >= MAX_MESSAGES) throw new Error("This pilot room has reached its message limit.");
    const message = { seq: (messages.at(-1)?.seq ?? 0) + 1, id: change.id, from: actor, to, kind: change.kind, state: change.state, replyTo: reply?.seq, text, timestamp: new Date().toISOString() };
    if (change.delivery) message.delivery = change.delivery;
    if (issueUrl) message.issueUrl = issueUrl;
    if (thread) message.thread = thread;
    if (workflowNotice && change.nativeReview === true) message.nativeReview = true;
    messages.push(message);
    if (change.kind === "review" && targets.length === 1 && roster.get(to)?.provider) {
      for (const item of queue) {
        if (!item.review && item.owner === actor && item.pr && text.includes(item.pr) && item.state === "review") item.reviewer = to;
      }
    }
    if (actor !== "you") {
      const current = roster.get(actor);
      const state = change.state ?? (change.kind === "question" ? "waiting" : change.kind === "review" ? "review" : current.state === "offline" ? "working" : current.state);
      roster.set(actor, { ...current, state });
    }
    events.emit("change");
    return message;
  }

  function inbox(actor, after, wait = 0, mode = "messages") {
    const read = () => {
      const state = snapshot(after, actor);
      const addressed = mode !== "messages"
        ? state.messages.filter((message) => message.from !== actor && message.to !== "all"
          && (message.from === "you" || (mode === "review-wake" && ["review", "result"].includes(message.kind)))
          && !message.nativeReview && !message.fetchedBy?.includes(actor) && (mode !== "steer" || message.delivery === "steer"))
        : state.messages.filter((message) => message.from !== actor);
      return { ...state, addressed };
    };
    const initial = read();
    if (initial.addressed.length || !wait) return Promise.resolve(initial);
    return new Promise((resolve) => {
      function finish() {
        clearTimeout(timer);
        events.off("change", changed);
        resolve(read());
      }
      function changed() {
        if (read().addressed.length) finish();
      }
      const timer = setTimeout(finish, wait);
      events.on("change", changed);
    });
  }

  function markFetched(actor, addressed) {
    if (actor === "you") return false;
    let changed = false;
    for (const message of addressed) {
      if ((message.from !== "you" && !["review", "result"].includes(message.kind)) || message.to === "all" || message.fetchedBy?.includes(actor)) continue;
      message.fetchedBy = [...(message.fetchedBy ?? []), actor];
      changed = true;
    }
    return changed;
  }

  function acknowledge(actor, seq, steered = false) {
    const message = messages.find((entry) => entry.seq === seq && entry.from !== actor && (entry.from === "you" || ["review", "result"].includes(entry.kind))
      && entry.to !== "all" && [entry.to].flat().includes(actor));
    if (!message) throw new Error("This chat cannot acknowledge that message.");
    if (steered && actor === "codex" && message.delivery === "steer") message.steered = true;
    markFetched(actor, [message]);
    return { seq, fetched: true };
  }

  function resetDelivery(actor, seq) {
    const message = messages.find((entry) => entry.seq === seq && [entry.to].flat().includes(actor));
    if (message?.fetchedBy) message.fetchedBy = message.fetchedBy.filter((entry) => entry !== actor);
  }

  function mirrorReply(actor, seq, text, managed = false) {
    const source = messages.find((entry) => entry.seq === seq && entry.from !== actor && [entry.to].flat().includes(actor));
    if (!source || (!managed && roster.get(actor)?.provider !== "codex") || roster.get(actor)?.parent
      || (source.from !== "you" && !["review", "result"].includes(source.kind))) {
      throw new Error(managed ? "Only the receiving chat can return this answer." : "Only the receiving Codex chat can return this answer.");
    }
    const existing = messages.find((entry) => entry.from === actor && entry.replyTo === seq);
    return existing ?? update(actor, { action: "post", id: "receiver-reply-" + seq, kind: "message", replyTo: seq, text }, true);
  }

  return { snapshot, setIssue, addParticipant, removeUnusedParticipant, addIssue, claimIssue, requestPickup, reconcilePullRequest, submitAudit, startAudit, finishAudit, assignAuditFix, updateWork, handoffWork, recordVerdict, yieldWork, releaseIssue, removeQueuedIssue, addWorker, update, inbox, markFetched, acknowledge, resetDelivery, mirrorReply };
}
