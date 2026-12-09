import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { getSessionInfo, listSessions, query } from "@anthropic-ai/claude-agent-sdk";
import { toolActivity } from "./thread-activity.mjs";

const sessionId = /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|(?:thr|thread)_[a-z0-9_-]{1,120})$/i;

export function validSessionId(id) {
  return typeof id === "string" && sessionId.test(id);
}

function localClaudeExecutable() {
  const bin = process.env.ISSUE_ROOM_CLAUDE_EXECUTABLE
    ?? (process.platform === "win32" && process.env.APPDATA
      ? join(process.env.APPDATA, "npm", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe") : undefined);
  return bin && existsSync(bin) ? bin : undefined;
}

export async function localClaudeSignInRequired() {
  const executable = localClaudeExecutable() ?? (process.platform === "win32" ? undefined : "claude");
  if (!executable) return undefined;
  try {
    const { stdout } = await promisify(execFile)(executable, ["auth", "status"], { windowsHide: true, timeout: 3500 });
    return JSON.parse(stdout).loggedIn === false;
  } catch (error) {
    try { return JSON.parse(error.stdout).loggedIn === false; }
    catch { return undefined; }
  }
}

export function claudeOptions({ cwd, resume, heartbeat, thinking, safe = false, review = false, localFix = false, invite, roomContext, environment }) {
  const bin = localClaudeExecutable();
  const env = { ...(environment ?? process.env) };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_MESSAGING_SOCKET;
  delete env.CLAUDE_CODE_MESSAGING_TOKEN;
  if (invite) env.ISSUE_ROOM_MANAGED_INVITE = invite;
  return {
    cwd,
    resume,
    env,
    ...(bin ? { pathToClaudeCodeExecutable: bin } : {}),
    permissionMode: localFix ? "acceptEdits" : "default",
    ...(roomContext ? { systemPrompt: { type: "preset", preset: "claude_code", append: roomContext, snapshot: false } } : {}),
    permissionPrompts: "none",
    ...(safe ? { tools: [], settingSources: [], strictMcpConfig: true } : {}),
    ...(review ? { tools: ["Read", "Glob", "Grep"], allowedTools: ["Read", "Glob", "Grep"], settingSources: [], strictMcpConfig: true } : {}),
    ...(localFix ? {
      tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash"],
      allowedTools: ["Bash(git status *)", "Bash(git diff *)", "Bash(git log *)", "Bash(git show *)",
        "Bash(git rev-parse HEAD)", "Bash(gh issue view *)",
        "Bash(gh pr view *)", "Bash(gh pr checks *)", "Bash(gh run view *)",
        "Bash(node --version)", "Bash(pnpm --version)", "Bash(pnpm install --frozen-lockfile*)",
        "Bash(python3 scripts/item_reference_check.py)", "Bash(python3 -I scripts/terminology_check.py)",
        "Bash(python scripts/item_reference_check.py)", "Bash(python -I scripts/terminology_check.py)",
        "Bash(pnpm --filter @cade/frontend test *)", "Bash(pnpm --filter @cade/frontend exec vitest run *)",
        "Bash(pnpm --filter @cade/frontend lint)",
        "Bash(pnpm --filter @cade/frontend typecheck)",
        "Bash(pnpm --filter @cade/ui exec vitest run src/components/game-chat.test.tsx)",
        "Bash(pnpm --filter @cade/ui lint)", "Bash(pnpm --filter @cade/ui typecheck)"],
      disallowedTools: ["Bash(go *)", "Bash(go.exe *)", "Bash(git push *)", "Bash(gh pr merge *)"],
      strictMcpConfig: true,
    } : {}),
    ...(heartbeat && thinking ? { hooks: {
      PreToolUse: [{ hooks: [async (input) => { heartbeat(toolActivity(input.tool_name, input.tool_input?.command, review)); return {}; }] }],
      PostToolUse: [{ hooks: [async () => { thinking(); return {}; }] }],
      PostToolUseFailure: [{ hooks: [async () => { thinking(); return {}; }] }],
    } } : {}),
  };
}

export async function runClaude({ binding, prompt, signal, started, working, thinking, safe, review, localFix, invite, roomContext, environment }) {
  const abortController = new AbortController();
  const abort = () => abortController.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const turn = query({
    prompt,
    options: { ...claudeOptions({ cwd: binding.cwd, resume: binding.id, heartbeat: working, thinking, safe, review, localFix, invite, roomContext, environment }), abortController },
  });
  let initialized = false;
  try {
    for await (const event of turn) {
      if (event.type === "system" && event.subtype === "init") {
        if (!validSessionId(event.session_id) || (binding.id && event.session_id !== binding.id)) {
          throw new Error("Claude opened a different session.");
        }
        initialized = event.session_id;
        started(event.session_id);
      }
      if (event.type === "result") {
        if (event.is_error && /authenticate|oauth|sign.in|logged.in/i.test(event.result ?? "")) throw new Error("Could not authenticate Claude Code.");
        if (!initialized || event.session_id !== initialized || event.subtype !== "success" || event.is_error) {
          if ((localFix || review) && initialized && event.session_id === initialized) {
            const detail = Array.isArray(event.errors) ? event.errors.filter((item) => typeof item === "string").join(" ") : event.result;
            if (typeof detail === "string" && detail.trim()) throw new Error("Claude stopped: " + detail.trim().slice(0, 220));
            if (typeof event.subtype === "string") throw new Error("Claude stopped (" + event.subtype + ").");
          }
          throw new Error("Claude could not complete the turn.");
        }
        return event.result;
      }
    }
    throw new Error("Claude disconnected before it returned a reply.");
  } finally {
    signal?.removeEventListener("abort", abort);
    turn.close();
  }
}

function discoverCodex(executable, method, params) {
  if (!executable) throw new Error("Start the room with Codex App Server enabled to find Codex chats.");
  const child = spawn(executable, ["app-server", "--listen", "stdio://"], {
    windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = createInterface({ input: child.stdout });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error("Codex did not answer.")), 12000);
    let settled = false;
    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.destroy();
      child.kill();
      if (error) reject(error);
      else resolve(value);
    }
    child.once("error", () => finish(new Error("Could not launch Codex App Server.")));
    child.once("exit", () => finish(new Error("Codex App Server closed.")));
    child.stdin.on("error", () => finish(new Error("Codex App Server closed its input.")));
    const send = (frame) => child.stdin.write(JSON.stringify(frame) + "\n");
    lines.on("line", (line) => {
      let frame;
      try { frame = JSON.parse(line); }
      catch { finish(new Error("Codex returned invalid data.")); return; }
      if (frame.error && [1, 2].includes(frame.id)) {
        finish(new Error("Codex could not load the saved chat."));
      } else if (frame.id === 1) {
        send({ method: "initialized" });
        send({ id: 2, method, params });
      } else if (frame.id === 2) {
        finish(null, frame.result);
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "skills-manager", version: "1.0.0" } } });
  });
}

const providers = {
  claude: {
    list: async () => (await listSessions({ limit: 25 })).map(({ sessionId, summary, customTitle, cwd }) =>
      ({ id: sessionId, title: customTitle || summary, cwd })),
    read: async (id) => {
      const chat = await getSessionInfo(id);
      return chat && { id: chat.sessionId, cwd: chat.cwd };
    },
  },
  codex: {
    list: async (exe) => (await discoverCodex(exe, "thread/list", {
      limit: 25, useStateDbOnly: true, sourceKinds: ["cli", "vscode", "appServer", "exec"],
    })).data.map(({ id, name, preview, cwd }) => ({ id, title: name || preview, cwd })),
    read: async (id, exe) => (await discoverCodex(exe, "thread/read", { threadId: id, includeTurns: false })).thread,
  },
};

export function supportsProvider(provider) {
  return typeof provider === "string" && Object.hasOwn(providers, provider);
}

export async function recentAgentSessions(provider, executable) {
  return (await providers[provider].list(executable)).filter(({ id, cwd }) => validSessionId(id) && cwd);
}

export async function findAgentSession(provider, id, executable) {
  const chat = await providers[provider].read(id, executable);
  if (chat?.id !== id || !chat.cwd || !existsSync(chat.cwd)) throw new Error("This saved chat or its workspace is unavailable.");
  return { id, cwd: chat.cwd, provider };
}
