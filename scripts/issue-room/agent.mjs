import { randomUUID } from "node:crypto";
import { watchClaude } from "./watch-claude.mjs";

const [, , origin, token, command, argument, ...words] = process.argv;
const valid = /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin ?? "") && /^[0-9a-f]{48}$/.test(token ?? "");

const commands = ["join", "status", "activity", "post", "ask", "review", "inbox", "wait", "watch", "ack", "reply", "claim", "work", "handoff", "verdict", "yield", "delegate"];
if (!valid || !commands.includes(command)) {
  console.error("Usage: node agent.mjs <local-url> <invite> <" + commands.join("|") + "> [arguments]");
  process.exit(1);
}

const reading = command === "inbox" || command === "wait";
const after = Number(argument ?? 0);
if ((reading || command === "watch") && (!Number.isSafeInteger(after) || after < 0)) {
  console.error("The inbox cursor must be a non-negative integer.");
  process.exit(1);
}

const headers = { Authorization: "Bearer " + token };
const text = words.join(" ");
const kind = { ask: "question", review: "review" }[command] ?? "message";
function requestBody() {
  switch (command) {
    case "join": return { action: "status", state: "working" };
    case "status":
      return text
        ? { action: "post", kind: "message", to: "all", text, state: argument, id: randomUUID() }
        : { action: "status", state: argument };
    case "ack": return { action: "ack", seq: after };
    case "activity": return { action: "activity", activity: argument };
    case "reply": return { action: "post", kind, replyTo: after, text, id: randomUUID() };
    case "claim": return { action: "claim", url: argument };
    case "work": return { action: "work", url: argument, state: words[0], pr: words[1] === "-" ? undefined : words[1], detail: words.slice(2).join(" ") };
    case "handoff": return { action: "handoff", url: argument, pr: words[0], commit: words[1], detail: words.slice(2).join(" ") };
    case "verdict": return { action: "verdict", url: argument, commit: words[0], verdict: words[1], detail: words.slice(2).join(" ") };
    case "yield": return { action: "yield", url: argument, detail: text };
    case "delegate": {
      const fileFlag = words.indexOf("--files", 2);
      return {
        action: "delegate", url: argument, role: words[0], cwd: words[1],
        task: words.slice(2, fileFlag < 0 ? undefined : fileFlag).join(" "),
        files: fileFlag < 0 ? [] : words.slice(fileFlag + 1),
      };
    }
    default: return { action: "post", kind, to: argument, text, id: randomUUID() };
  }
}
const body = requestBody();

try {
  if (command === "watch") {
    await watchClaude({ origin, headers, after });
  } else {
    const path = reading ? "/api/room?after=" + after + "&wait=" + (command === "wait" ? 20000 : 0) : "/api/room";
    const response = await fetch(origin + path, reading
      ? { headers, signal: AbortSignal.timeout(25000) }
      : { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "The local issue room rejected the request.");
    if (reading) {
      const { issue, queue, roster, messages, addressed, rules } = result;
      console.log(JSON.stringify({ issue, queue, roster, messages: addressed, addressed, cursor: result.cursor ?? messages.at(-1)?.seq ?? after, rules }, null, 2));
    } else if (body.action === "status") {
      console.log(JSON.stringify({ issue: result.issue, roster: result.roster, rules: result.rules }, null, 2));
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
