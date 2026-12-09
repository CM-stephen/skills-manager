import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const [, , executable, threadId, origin, after] = process.argv;
const token = process.env.ISSUE_ROOM_CODEX_INVITE;
if (!executable || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(threadId ?? "")
    || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin ?? "") || !/^[a-f0-9]{48}$/.test(token ?? "")
    || !/^\d+$/.test(after ?? "") || !Number.isSafeInteger(Number(after))) {
  console.error("Set ISSUE_ROOM_CODEX_INVITE and run watch-codex.mjs <Codex executable> <existing chat ID> <local room URL> <cursor>.");
  process.exit(1);
}

const headers = { Authorization: "Bearer " + token };
const cursorPath = process.env.ISSUE_ROOM_CODEX_CURSOR_PATH;
const childEnv = { ...process.env };
delete childEnv.ISSUE_ROOM_CODEX_INVITE;
const child = spawn(executable, ["app-server", "--listen", "stdio://"], {
  stdio: ["pipe", "pipe", "ignore"],
  windowsHide: true,
  env: childEnv,
});
const pending = new Map();
let nextId = 0;
let activeTurn;
let stopped;
let heartbeat;
let receiverState = "waiting";
let activity = "idle";
let lastReport = Promise.resolve();
const workItems = new Set(["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "webSearch", "collabAgentToolCall"]);
const shutdown = new AbortController();

function stop(error) {
  if (stopped) return;
  stopped = error;
  shutdown.abort();
  for (const reject of pending.values()) reject({ error: { message: error.message } });
  activeTurn?.reject(error);
}

child.on("error", stop);
child.on("exit", () => stop(new Error("The Codex app server disconnected.")));
child.stdin.on("error", stop);
const lines = createInterface({ input: child.stdout });
const write = (frame) => child.stdin.write(JSON.stringify(frame) + "\n");

lines.on("line", (line) => {
  let frame;
  try {
    frame = JSON.parse(line);
  } catch {
    stop(new Error("The Codex app server returned an invalid response."));
    return;
  }
  if (frame.id !== undefined && frame.method) {
    write({ id: frame.id, error: { code: -32601, message: "This room connection cannot approve or answer an interactive request." } });
    console.error("The Codex chat needs interactive input.");
    if (activeTurn) {
      activeTurn.blocked = true;
      setActivity("blocked");
    }
    return;
  }
  pending.get(frame.id)?.(frame);
  if (frame.method === "item/started" && frame.params.threadId === threadId && activeTurn) {
    const { item } = frame.params;
    if (workItems.has(item.type)) {
      activeTurn.work.add(item.id);
      if (!activeTurn.blocked) setActivity("working");
    }
  }
  if (frame.method === "item/completed" && frame.params.threadId === threadId && activeTurn) {
    const { item, turnId } = frame.params;
    if (activeTurn.work.delete(item.id) && !activeTurn.work.size && !activeTurn.blocked) setActivity("thinking");
    if (item.type === "agentMessage" && item.phase !== "commentary" && typeof item.text === "string") {
      activeTurn.answers.set(turnId, item.text);
    }
  }
  if (frame.method === "turn/completed" && frame.params.threadId === threadId && activeTurn) {
    activeTurn.result = frame.params.turn;
    activeTurn.notify?.();
  }
});

function rpc(method, params) {
  if (stopped) return Promise.reject(stopped);
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(method + " did not return."));
    }, 15000);
    pending.set(id, (frame) => {
      clearTimeout(timer);
      pending.delete(id);
      if (frame.error) reject(Object.assign(new Error(frame.error.message), { code: frame.error.code }));
      else resolve(frame.result);
    });
    write({ id, method, params });
  });
}

async function acquireChat() {
  let reported = false;
  for (;;) {
    try {
      const resumed = await rpc("thread/resume", { threadId, excludeTurns: true });
      if (resumed.thread.id !== threadId) throw new Error("Codex did not resume the selected chat.");
      return;
    } catch (error) {
      if (error.code !== -32600 || !error.message.includes("thread " + threadId + " already has an active writer")) {
        throw error;
      }
      if (!reported) {
        console.log("Waiting for Codex Desktop to release this chat. New requests will stay in the room.");
        reported = true;
        setReceiverState("waiting");
      }
      await delay(3000, undefined, { signal: shutdown.signal });
    }
  }
}

function reportPresence() {
  const body = JSON.stringify({ action: "receiver_" + receiverState, activity });
  lastReport = lastReport.then(async () => {
    const response = await fetch(origin + "/api/room", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
  }).catch(() => {});
}

function setActivity(next) {
  if (activity === next) return;
  activity = next;
  reportPresence();
}

function setReceiverState(state) {
  receiverState = state;
  clearInterval(heartbeat);
  reportPresence();
  heartbeat = setInterval(reportPresence, 15000);
  heartbeat.unref();
}

function saveCursor(cursor) {
  if (!cursorPath) return;
  const pendingPath = cursorPath + ".next";
  writeFileSync(pendingPath, JSON.stringify({ threadId, cursor }), { mode: 0o600 });
  renameSync(pendingPath, cursorPath);
}

async function acknowledge(seq) {
  const res = await fetch(origin + "/api/room", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "ack", seq }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) console.error("Could not record the acceptance of room message #" + seq + ".");
}

async function deliver(message) {
  const turn = { answers: new Map(), work: new Set(), blocked: false };
  activeTurn = turn;
  setActivity("thinking");
  const sender = message.from === "you" ? "the room owner" : "@" + message.from;
  const text = "Room message #" + message.seq + " from " + sender + " in Skills Manager. "
    + "Your final answer will appear as your reply in the room. Use the room invite for progress, ticket actions and review requests.\n\n" + message.text;
  const started = await rpc("turn/start", { threadId, input: [{ type: "text", text }] });
  await acknowledge(message.seq).catch(() => console.error("Could not record the acceptance of room message #" + message.seq + "."));
  if (stopped) throw stopped;
  if (!turn.result) await new Promise((resolve, reject) => { turn.notify = resolve; turn.reject = reject; });
  activeTurn = undefined;
  setActivity(turn.blocked || turn.result.status === "failed" ? "blocked" : "idle");
  console.log("Room message #" + message.seq + " reached the existing Codex chat. Turn " + turn.result.status + ".");
  if (started.turn.id !== turn.result.id) throw new Error("An unexpected Codex turn completed.");
  const answer = turn.answers.get(started.turn.id)?.trim();
  if (!answer || turn.result.status !== "completed") return;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(origin + "/api/room", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "receiver_reply", seq: message.seq, text: answer.slice(0, 4000) }),
        signal: AbortSignal.timeout(5000),
      });
      await res.body?.cancel();
      if (res.ok) return;
      if (res.status < 500) break;
    } catch {
      if (stopped) break;
    }
    if (attempt < 2) await delay(500);
  }
  console.error("Could not return the Codex answer to room message #" + message.seq + ".");
}

try {
  await rpc("initialize", { clientInfo: { name: "skills-manager-issue-room", version: "1.0.0" } });
  write({ method: "initialized" });
  await acquireChat();
  setReceiverState("connected");
  console.log("Connected to the existing Codex chat.");
  const last = cursorPath && existsSync(cursorPath) ? JSON.parse(readFileSync(cursorPath, "utf8")) : null;
  let cursor = last?.threadId === threadId && Number.isSafeInteger(last.cursor) && last.cursor >= 0 ? last.cursor : Number(after);
  saveCursor(cursor);
  while (!stopped) {
    let response;
    try {
      response = await fetch(origin + "/api/room?wake=3&wait=20000&after=" + cursor, {
        headers,
        signal: AbortSignal.any([AbortSignal.timeout(25000), shutdown.signal]),
      });
    } catch {
      if (!stopped) await delay(2000, undefined, { signal: shutdown.signal });
      continue;
    }
    if ([408, 429].includes(response.status) || response.status >= 500) {
      await response.body?.cancel();
      await delay(2000, undefined, { signal: shutdown.signal });
      continue;
    }
    if (!response.ok) throw new Error("Issue Room returned HTTP " + response.status + ".");
    const { pending: messages, cursor: next } = await response.json();
    if (!Array.isArray(messages) || !Number.isSafeInteger(next) || next < cursor) throw new Error("Invalid Issue Room notification.");
    for (const message of messages) {
      await deliver(message);
      saveCursor(message.seq);
    }
    if (cursor !== next) saveCursor(next);
    cursor = next;
  }
} catch (error) {
  console.error(stopped?.message ?? error.message);
  process.exitCode = 1;
} finally {
  clearInterval(heartbeat);
  lines.close();
  child.stdin.end();
  child.kill();
}
