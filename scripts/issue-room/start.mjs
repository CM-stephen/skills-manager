import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const port = Number(process.env.ISSUE_ROOM_PORT || 1423);
const origin = "http://127.0.0.1:" + port;
const statePath = process.env.ISSUE_ROOM_STATE_PATH || join(tmpdir(), "skills-manager-issue-room-" + port + ".json");
const configPath = statePath + ".config";
const [, , selectedChat, selectedWorkspace] = process.argv;

function executablePath() {
  if (process.env.ISSUE_ROOM_CODEX_EXECUTABLE) return realpathSync(process.env.ISSUE_ROOM_CODEX_EXECUTABLE);
  if (process.platform === "win32") {
    try {
      const install = execFileSync("powershell.exe", [
        "-NoProfile", "-NonInteractive", "-Command",
        "(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation",
      ], { encoding: "utf8", windowsHide: true, timeout: 5000 }).trim();
      if (install) return realpathSync(join(install, "app", "resources", "codex.exe"));
    } catch {
      // Fall back to a standalone executable on PATH.
    }
  }
  const lookup = process.platform === "win32" ? "where.exe" : "which";
  const name = process.platform === "win32" ? "codex.exe" : "codex";
  return realpathSync(execFileSync(lookup, [name], { encoding: "utf8", windowsHide: true, timeout: 5000 }).trim().split(/\r?\n/, 1)[0]);
}

function loadConfig() {
  if (!selectedChat && !selectedWorkspace && existsSync(configPath)) return JSON.parse(readFileSync(configPath, "utf8"));
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(selectedChat ?? "") || !selectedWorkspace || !isAbsolute(selectedWorkspace)) {
    throw new Error("On first use, run npm run issue-room -- <existing Codex chat ID> <absolute workspace path>.");
  }
  const config = { threadId: selectedChat, workspace: realpathSync(selectedWorkspace) };
  writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
  return config;
}

async function reachable() {
  try { return (await fetch(origin + "/issue-room", { signal: AbortSignal.timeout(1000) })).ok; }
  catch { return false; }
}

if (await reachable()) {
  console.log("Issue Room is already running at " + origin + "/issue-room.");
} else {
  let relay;
  let receiver;
  try {
    const config = loadConfig();
    const executable = executablePath();
    const env = {
      ...process.env,
      ISSUE_ROOM_PORT: String(port),
      ISSUE_ROOM_STATE_PATH: statePath,
      ISSUE_ROOM_CODEX_EXECUTABLE: executable,
      ISSUE_ROOM_LEGACY_CODEX_SESSION: config.threadId,
      ISSUE_ROOM_WORKSPACE: config.workspace,
    };
    relay = spawn(process.execPath, ["scripts/issue-room/serve.mjs"], { env, windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
    let relayExited = false;
    const exited = new Promise((resolve) => relay.once("exit", () => {
      relayExited = true;
      resolve();
    }));
    let ready = false;
    relay.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      if (chunk.toString().includes("Skills Manager issue room:")) ready = true;
    });
    for (let attempt = 0; !ready; attempt++) {
      if (attempt === 30 || relayExited) throw new Error("Issue Room could not start.");
      await delay(300);
    }
    const saved = JSON.parse(readFileSync(statePath, "utf8"));
    let retryDelay = 1000;
    while (!relayExited) {
      receiver = spawn(process.execPath, [
        "scripts/issue-room/watch-codex.mjs", executable, config.threadId, origin, String(saved.room.cursor),
      ], { env: { ...env, ISSUE_ROOM_CODEX_INVITE: saved.tokens.codex, ISSUE_ROOM_CODEX_CURSOR_PATH: statePath + ".codex-cursor" }, windowsHide: true, stdio: "inherit" });
      const startedAt = Date.now();
      await Promise.race([new Promise((resolve) => receiver.once("exit", resolve)), exited]);
      if (relayExited) break;
      if (Date.now() - startedAt >= 60000) retryDelay = 1000;
      console.error("The Codex receiver stopped. The room will retry the connection.");
      await Promise.race([delay(retryDelay), exited]);
      retryDelay = Math.min(retryDelay * 2, 30000);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    receiver?.kill();
    relay?.kill();
  }
}
