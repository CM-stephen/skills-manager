import { execFileSync } from "node:child_process";
import { closeSync, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

const excerptBytes = 10000;

export function readWorkerContext(cwd, files = []) {
  if (!Array.isArray(files) || files.length > 5 || files.some((file) => typeof file !== "string" || !file || isAbsolute(file))) {
    throw new Error("Attach up to 5 tracked files with paths relative to the worktree.");
  }
  return [...new Set(files)].map((file) => {
    const path = realpathSync(resolve(cwd, file));
    const location = relative(cwd, path);
    if (!location || isAbsolute(location) || location === ".." || location.startsWith(".." + sep)
        || /(?:^|[/\\])(?:\.env(?:\.|$)|\.git(?:[/\\]|$)|[^/\\]*\.(?:pem|key|p12)$)/i.test(location)) {
      throw new Error("Use tracked source files inside this worktree.");
    }
    try {
      const literal = ":(literal)" + location.replaceAll("\\", "/");
      execFileSync("git", ["-C", cwd, "ls-files", "--error-unmatch", "--", literal], { stdio: "ignore", windowsHide: true, timeout: 3000 });
    } catch {
      throw new Error("Workers can receive only files tracked in the selected worktree.");
    }
    const handle = openSync(path, "r");
    try {
      const stat = fstatSync(handle);
      if (!stat.isFile()) throw new Error("Attach a tracked source file.");
      const buffer = Buffer.alloc(excerptBytes);
      const size = readSync(handle, buffer);
      const text = buffer.subarray(0, size).toString("utf8");
      if (text.includes("\0")) throw new Error("Attach text files for a worker.");
      return { path: location.replaceAll("\\", "/"), text, truncated: stat.size > size };
    } finally {
      closeSync(handle);
    }
  });
}
