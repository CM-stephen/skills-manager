import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

async function github(args) {
  const { stdout } = await run("gh", args, {
    windowsHide: true,
    timeout: 20000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: "1" },
  });
  return JSON.parse(stdout);
}

async function graphql(query, fields = []) {
  return (await github(["api", "graphql", "-f", "query=" + query, ...fields])).data;
}

export async function searchRoomIssues(anchor, query, includeUnassigned = false) {
  const repository = new URL(anchor).pathname.split("/").slice(1, 3).join("/");
  const number = /^#?(\d+)$/.exec(query);
  const { login } = await github(["api", "user"]);
  const convert = (item) => ({ number: item.number, url: item.html_url, title: item.title, priority: "", week: "",
    assignees: item.assignees.map(({ login }) => login) });
  const eligible = (item) => item.state === "open" && !item.pull_request
    && (item.assignees.some((entry) => entry.login === login) || (includeUnassigned && item.assignees.length === 0));
  if (number) {
    const item = await github(["api", `repos/${repository}/issues/${number[1]}`]).catch((error) => {
      if (/404/.test(error.stderr ?? "")) return null;
      throw error;
    });
    return item && eligible(item) ? [convert(item)] : [];
  }
  const terms = query.replace(/[^\p{L}\p{N} _-]/gu, " ").trim();
  if (!terms) return [];
  const base = `repo:${repository} is:open is:issue in:title ${terms}`;
  const assignments = [login, ...(includeUnassigned ? ["none"] : [])];
  try {
    const pages = await Promise.all(assignments.map((assignee) => github(["api", "-X", "GET", "search/issues", "-f",
      "q=" + base + " " + (assignee === "none" ? "no:assignee" : "assignee:" + assignee), "-f", "per_page=20"])));
    return pages.flatMap(({ items }) => items.filter(eligible).map(convert));
  } catch (error) {
    if (!/rate limit/i.test(error.stderr ?? "")) throw error;
    const words = terms.toLowerCase().split(/\s+/);
    const issues = await listRecentIssues(repository, assignments);
    return issues.filter((item) => eligible(item) && words.every((word) => item.title.toLowerCase().includes(word))).map(convert);
  }
}

async function listRecentIssues(repository, assignments) {
  const pages = await Promise.all(assignments.map((assignee) => github(["api", "-X", "GET", `repos/${repository}/issues`,
    "-f", "state=open", "-f", "assignee=" + assignee, "-f", "per_page=100"])));
  return pages.flat();
}

function weekOrder(week) {
  const labels = ["code freeze", "pre-prod gate", "post-launch"];
  const index = labels.findIndex((label) => week.toLowerCase().startsWith(label));
  return index < 0 ? labels.length : index;
}

function priorityOrder(priority) {
  return Number(priority.match(/^P(\d+)\b/i)?.[1] ?? Infinity);
}

export function rankIssueFallback(items, login) {
  const blockedLabels = new Set(["parked", "legal-blocked", "owner-decision", "wontfix", "duplicate"]);
  return items.flatMap((item) => {
    const labels = (item.labels ?? []).map((label) => typeof label === "string" ? label : label.name);
    const assignees = (item.assignees ?? []).map(({ login }) => login);
    const labelPriority = labels.find((label) => /^(?:priority:\s*)?P[0-9]\b/i.test(label));
    const priority = labelPriority?.replace(/^priority:\s*/i, "")?.match(/^P\d+/i)?.[0]
      ?? /^\s*(?:\*\*)?Priority\s*:(?:\*\*)?[^\r\n]*?\b(P\d+)\b/im.exec(item.body ?? "")?.[1] ?? "";
    if (item.pull_request || item.state !== "open" || labels.some((label) => blockedLabels.has(label.toLowerCase()))
      || (assignees.length ? assignees.some((name) => name.toLowerCase() !== login.toLowerCase()) : priority.toUpperCase() !== "P0")) return [];
    return [{ number: item.number, url: item.html_url, title: item.title, priority: priority.toUpperCase(), assignees, week: "" }];
  }).sort((a, b) => priorityOrder(a.priority) - priorityOrder(b.priority)
    || a.assignees.length - b.assignees.length || b.number - a.number);
}

export function readyIssues(items, { login, repository }) {
  return items.flatMap((item) => {
    const { content, assignees, status, priority = "" } = item;
    const assigned = assignees ?? [];
    const yours = assigned.length > 0 && assigned.every((assignee) => assignee.toLowerCase() === login.toLowerCase());
    const unassignedP0 = assigned.length === 0 && priorityOrder(priority) === 0;
    if (content?.type !== "Issue" || content.repository?.toLowerCase() !== repository.toLowerCase()
      || !Number.isSafeInteger(content.number) || item.archived
      || (!yours && !unassignedP0)
      || status?.toLowerCase() !== "ready"
      || !["", "none"].includes((item["blocker Type"] ?? "").toLowerCase())) return [];
    return [{ number: content.number, url: content.url, title: content.title, priority, assignees: assigned, week: item["target Week"] ?? "" }];
  }).sort((a, b) => priorityOrder(a.priority) - priorityOrder(b.priority)
    || a.assignees.length - b.assignees.length || weekOrder(a.week) - weekOrder(b.week) || a.number - b.number);
}

function available(issue) {
  return issue?.state === "OPEN"
    && !issue.blockedBy.pageInfo.hasNextPage
    && issue.blockedBy.nodes.every((node) => node?.state === "CLOSED")
    && !issue.closedByPullRequestsReferences.pageInfo.hasNextPage
    && issue.closedByPullRequestsReferences.nodes.every((node) => node?.state === "CLOSED");
}

export async function readWorkSuggestions(anchor) {
  try { return await readProjectSuggestions(anchor); }
  catch (error) {
    if (!/rate limit|resource not accessible|insufficient scopes/i.test(error.stderr ?? "")) throw error;
    const repository = new URL(anchor).pathname.split("/").slice(1, 3).join("/");
    const { login } = await github(["api", "user"]);
    const issues = await listRecentIssues(repository, [login, "none"]);
    return { project: null, fallback: true, issues: rankIssueFallback(issues, login) };
  }
}

async function readProjectSuggestions(anchor) {
  const [, owner, name, , number] = new URL(anchor).pathname.split("/");
  const repoFields = ["-f", "owner=" + owner, "-f", "name=" + name];
  const { viewer, repository } = await graphql(`
    query ($owner: String!, $name: String!, $number: Int!) {
      viewer { login }
      repository(owner: $owner, name: $name) {
        issue(number: $number) {
          projectItems(first: 20) {
            nodes { project { number title closed owner { ... on Organization { login } ... on User { login } } } }
          }
        }
      }
    }
  `, [...repoFields, "-F", "number=" + number]);
  const project = repository?.issue?.projectItems.nodes.map((entry) => entry?.project)
    .find((entry) => entry?.owner?.login && !entry.closed);
    if (!project) return { project: null, issues: [] };

  const { items } = await github(["project", "item-list", String(project.number),
    "--owner", project.owner.login, "--limit", "500", "--format", "json"]);
  const candidates = readyIssues(items, { login: viewer.login, repository: owner + "/" + name });
  const issues = [];
  for (let index = 0; index < candidates.length; index += 20) {
    const batch = candidates.slice(index, index + 20);
    const fields = batch.map(({ number }) => "issue" + number + ": issue(number:" + number + ") { ...Eligibility }");
    const data = await graphql(`
      query ($owner: String!, $name: String!) {
        repository(owner: $owner, name: $name) { ${fields.join("\n")} }
      }
      fragment Eligibility on Issue {
        state
        blockedBy(first: 20) { nodes { state } pageInfo { hasNextPage } }
        closedByPullRequestsReferences(first: 20, includeClosedPrs: true) { nodes { state } pageInfo { hasNextPage } }
      }
    `, repoFields);
    issues.push(...batch.filter(({ number }) => available(data.repository["issue" + number])));
  }
  return { project: project.title, issues };
}
