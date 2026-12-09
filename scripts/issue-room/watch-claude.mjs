import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

function deliverMessage(pipe, token, { seq, text, from, issueUrl }) {
  const sender = from === "you" ? "the room owner" : "@" + from;
  const content = "Direct message #" + seq + " from " + sender + " in Skills Manager. "
    + "Confirm receipt with ack " + seq + ". Use the room CLI to report activity working during tool work, idle at the end, or blocked when you need help. Reply in the room.\n" + (issueUrl ? "Ticket: " + issueUrl + "\n" : "") + "\n" + text;
  const auth = JSON.stringify({ type: "auth", token });
  const message = JSON.stringify({ type: "user", message: { role: "user", content } });
  return new Promise((resolve, reject) => {
    const socket = createConnection(pipe);
    socket.setTimeout(3000, () => socket.destroy(new Error("Claude’s messaging connection timed out.")));
    socket.once("error", () => reject(new Error("Claude’s messaging connection closed. Start the listener within the open Claude Code chat.")));
    socket.once("connect", () => {
      socket.end(auth + "\n" + message + "\n", resolve);
    });
  });
}

export async function watchClaude({ origin, headers, after }) {
  const pipe = process.env.CLAUDE_CODE_MESSAGING_SOCKET;
  const token = process.env.CLAUDE_CODE_MESSAGING_TOKEN;
  if (!pipe || !token) {
    throw new Error("Start watch from the Claude Code chat you want to wake. It needs that chat’s local messaging connection.");
  }
  let cursor = after;
  let failures = 0;
  let announced = false;
  for (;;) {
    let response;
    try {
      response = await fetch(origin + "/api/room?wake=3&wait=20000&after=" + cursor, {
        headers,
        signal: AbortSignal.timeout(25000),
      });
      if ([408, 429].includes(response.status) || response.status >= 500) {
        await response.body?.cancel();
        response = undefined;
      }
    } catch (error) {
      if (!(error instanceof TypeError) && error?.name !== "TimeoutError") throw error;
    }
    if (!response) {
      failures += 1;
      if (failures === 1) console.log("Issue Room is unavailable. Reconnecting.");
      await delay(Math.min(500 * failures, 5000));
      continue;
    }
    if (!response.ok) {
      throw new Error("Issue Room returned HTTP " + response.status + ". Use the current Claude invite and room server.");
    }
    failures = 0;
    if (!announced) {
      console.log("Watching for direct messages and peer review requests.");
      announced = true;
    }
    const { pending, cursor: next } = await response.json();
    if (!Array.isArray(pending) || !Number.isSafeInteger(next) || next < cursor) {
      throw new Error("This room server does not support the listener.");
    }
    for (const message of pending) {
      await deliverMessage(pipe, token, message);
    }
    cursor = next;
  }
}
