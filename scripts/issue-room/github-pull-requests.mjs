import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const day = 24 * 60 * 60 * 1000;
const maxPages = 20;
const maxReadTime = 25000;
const query = `
  query RoomPullRequests($owner: String!, $name: String!, $state: PullRequestState!, $cursor: String) {
    repository(owner: $owner, name: $name) {
      pullRequests(first: 100, after: $cursor, states: [$state], orderBy: {field: UPDATED_AT, direction: DESC}) {
        pageInfo { hasNextPage endCursor }
        nodes {
          number title url isDraft updatedAt mergedAt
          author { login }
          comments(first: 1) { totalCount }
          reviewThreads(first: 1) { totalCount }
        }
      }
    }
  }
`;

function githubPr(node) {
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    author: node.author?.login ?? null,
    isDraft: node.isDraft,
    updatedAt: node.updatedAt,
    mergedAt: node.mergedAt,
    comments: node.comments.totalCount,
    reviewThreads: node.reviewThreads.totalCount,
  };
}

async function pullRequestPage({ owner, name, state, cursor, deadline }) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("GitHub did not return the pull requests in time. Try refreshing.");
  const args = [
    "api", "graphql", "--hostname", "github.com", "-f", "query=" + query,
    "-f", "owner=" + owner, "-f", "name=" + name, "-f", "state=" + state,
  ];
  if (cursor) args.push("-f", "cursor=" + cursor);
  let stdout;
  try {
    ({ stdout } = await run("gh", args, {
      windowsHide: true,
      timeout: Math.min(remaining, 12000),
      maxBuffer: 3 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: "1" },
    }));
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("Install the GitHub CLI to load pull requests.");
    if (error.killed) throw new Error("GitHub did not return the pull requests in time. Try refreshing.");
    throw new Error("Could not read pull requests from GitHub. Check that GitHub CLI is signed in and has access to this repository.");
  }
  try {
    const result = JSON.parse(stdout);
    const page = result.data.repository.pullRequests;
    if (result.errors?.length || !Array.isArray(page.nodes) || typeof page.pageInfo.hasNextPage !== "boolean") {
      throw new Error("Invalid pull request page.");
    }
    return page;
  } catch {
    throw new Error("GitHub returned incomplete pull request data. Try refreshing.");
  }
}

async function listPullRequests({ owner, name, state, since, deadline }) {
  const rows = new Map();
  let cursor;
  for (let index = 0; index < maxPages; index++) {
    const { nodes, pageInfo } = await pullRequestPage({ owner, name, state, cursor, deadline });
    for (const node of nodes) {
      if (!node || (since && (!node.mergedAt || Date.parse(node.mergedAt) < since))) continue;
      if (!rows.has(node.number)) rows.set(node.number, githubPr(node));
    }
    // A merge updates its pull request, so older updates cannot contain newer merges.
    if (!pageInfo.hasNextPage || (since && Date.parse(nodes.at(-1)?.updatedAt) < since)) return [...rows.values()];
    if (!pageInfo.endCursor || pageInfo.endCursor === cursor) break;
    cursor = pageInfo.endCursor;
  }
  throw new Error("GitHub did not return the full pull request list within the room’s paging limit.");
}

export async function readPullRequests(repository, { now = new Date(), scope = "all" } = {}) {
  const slug = typeof repository === "string" ? repository.match(/^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([\w.-]{1,100})$/) : null;
  if (!slug || [".", ".."].includes(slug[2])) throw new Error("Link a GitHub repository before loading pull requests.");
  const [, owner, name] = slug;
  const since = now.getTime() - 30 * day;
  const deadline = Date.now() + maxReadTime;
  const [open, merged] = await Promise.all([
    scope === "merged" ? [] : listPullRequests({ owner, name, state: "OPEN", deadline }),
    scope === "open" ? [] : listPullRequests({ owner, name, state: "MERGED", since, deadline }),
  ]);
  merged.sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt) || b.number - a.number);
  return {
    repository,
    updatedAt: now.toISOString(),
    mergedSince: new Date(since).toISOString(),
    open,
    merged,
  };
}
