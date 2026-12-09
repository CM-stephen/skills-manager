export const activityStates = new Set(["idle", "thinking", "working", "coding", "testing", "reviewing", "blocked"]);

export function toolActivity(tool, command = "", review = false) {
  if (/\b(?:vitest|jest|pytest|playwright|cargo test|go test|npm test|pnpm test|bun test|npm run (?:test|lint|typecheck)|pnpm (?:lint|typecheck)|tsc)\b/i.test(command)) return "testing";
  if (review) return "reviewing";
  if (["fileChange", "file_change", "Edit", "Write", "MultiEdit"].includes(tool)) return "coding";
  return "working";
}
