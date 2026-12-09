import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { providerUserText } from "./provider-user-text.mjs";
import { runClaude } from "./agent-providers.mjs";

export function manageAgentSessions({ room, bindings, save, origin, tokens, rules, cli, executable, statePath, runClaudeTurn = runClaude }) {
  const activity = new Map();
  const activeIssues = new Map();
  const children = new Map();
  const running = new Map();
  const retryTimers = new Map();
  const receiver = fileURLToPath(new URL("./watch-codex.mjs", import.meta.url));
  let stopping = false;

  function startCodex(actor, binding, attempt = 0) {
    if (stopping || children.has(actor) || retryTimers.has(actor)) return;
    const env = {
      ...process.env,
      ISSUE_ROOM_CODEX_INVITE: tokens.get(actor),
      ISSUE_ROOM_CODEX_CURSOR_PATH: statePath + ".managed-" + actor,
      ISSUE_ROOM_AGENT_ACTOR: actor,
      ISSUE_ROOM_PROVIDER_LIMIT: process.env.ISSUE_ROOM_TEXT_ONLY ? "read-only" : "",
    };
    const child = spawn(process.execPath, [receiver, executable, binding.id, origin, String(binding.after)], {
      cwd: binding.cwd, env, windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    children.set(actor, child);
    const started = Date.now();
    function reconnect() {
      if (children.get(actor) !== child) return;
      children.delete(actor);
      if (stopping) return;
      const count = Date.now() - started > 60000 ? 0 : attempt + 1;
      const timer = setTimeout(() => {
        retryTimers.delete(actor);
        startCodex(actor, binding, count);
      }, Math.min(1000 * 2 ** count, 30000));
      retryTimers.set(actor, timer);
    }
    child.once("error", reconnect);
    child.once("exit", reconnect);
  }

  async function drainClaude(actor, binding) {
    if (stopping || running.has(actor) || binding.failure) return;
    const controller = new AbortController();
    running.set(actor, controller);
    try {
      for (;;) {
        const { addressed } = await room.inbox(actor, binding.after, 0, "review-wake");
        const message = addressed[0];
        if (!message || stopping) break;
        activity.set(actor, "thinking");
        activeIssues.set(actor, message.issueUrl);
        binding.inFlight = message.seq;
        save();
        try {
          const prompt = providerUserText(message, actor);
          const roomContext = [
            "Your final answer appears in Issue Room. For progress, questions and ticket actions, use the room CLI provided in this session.",
            cli(message.issueUrl),
            "For room updates, use short paragraphs or bullets. Put a space before and after PR numbers, check IDs, and commit SHAs.",
            "Room rules:\n" + rules.join("\n"),
            ...(message.issueUrl ? ["Ticket: " + message.issueUrl] : []),
          ].join("\n");
          const answer = await runClaudeTurn({
            binding, prompt, roomContext, signal: controller.signal, invite: tokens.get(actor), safe: process.env.ISSUE_ROOM_TEXT_ONLY === "1",
            started: () => { room.acknowledge(actor, message.seq); save(); },
            working: (phase = "working") => activity.set(actor, phase),
            thinking: () => activity.set(actor, "thinking"),
          });
          if (answer?.trim()) room.mirrorReply(actor, message.seq, answer.trim().slice(0, 4000), true);
          binding.after = message.seq;
          delete binding.inFlight;
          save();
        } catch (error) {
          if (stopping) return;
          const alreadyAccepted = room.snapshot().messages.some(({ seq, fetchedBy }) => seq === message.seq && fetchedBy?.includes(actor));
          const reason = error instanceof Error ? error.message : "";
          binding.failure = /authenticate|oauth|sign.in|logged.in/i.test(reason)
            ? "Claude sign-in expired. Sign in to Claude Code and retry."
            : alreadyAccepted ? "Claude stopped after accepting a message. Retry only if you want to send it again."
              : "Could not open the saved Claude chat. Check that Claude is signed in and release the chat if it is open elsewhere.";
          console.error("Managed Claude turn stopped:", error instanceof Error ? error.message : String(error));
          save();
          break;
        }
      }
    } finally {
      running.delete(actor);
      activity.delete(actor);
      activeIssues.delete(actor);
    }
  }

  function kick() {
    for (const [actor, binding] of bindings) {
      if (binding.provider === "codex" && executable) startCodex(actor, binding);
      if (binding.provider === "claude") void drainClaude(actor, binding).catch((error) => console.error("Could not process Claude inbox:", error.message));
    }
  }

  function retry(actor) {
    const binding = bindings.get(actor);
    if (!binding?.failure || running.has(actor)) throw new Error("This chat has no stopped message to retry.");
    if (binding.inFlight) room.resetDelivery(actor, binding.inFlight);
    delete binding.inFlight;
    delete binding.failure;
    save();
    kick();
  }

  function stop() {
    stopping = true;
    for (const child of children.values()) child.kill();
    for (const timer of retryTimers.values()) clearTimeout(timer);
    for (const controller of running.values()) controller.abort();
  }

  return { activity, activeIssues, kick, retry, stop };
}
