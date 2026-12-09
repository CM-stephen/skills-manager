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

function weekOrder(week) {
  const labels = ["code freeze", "pre-prod gate", "post-launch"];
  const index = labels.findIndex((label) => week.toLowerCase().startsWith(label));
  return index < 0 ? labels.length : index;
}

function priorityOrder(priority) {
  return Number(priority.match(/^P(\d+)\b/i)?.[1] ?? Infinity);
}

export function readyIssues(items, { login, repository }) {
  return items.flatMap((item) => {
    const { content, assignees, status, priority = "" } = item;
    if (content?.type !== "Issue" || content.repository?.toLowerCase() !== repository.toLowerCase()
      || !Number.isSafeInteger(content.number) || item.archived
      || !assignees?.some((assignee) => assignee.toLowerCase() === login.toLowerCase())
      || status?.toLowerCase() !== "ready"
      || !["", "none"].includes((item["blocker Type"] ?? "").toLowerCase())) return [];
    return [{ number: content.number, url: content.url, title: content.title, priority, week: item["target Week"] ?? "" }];
  }).sort((a, b) => weekOrder(a.week) - weekOrder(b.week)
    || priorityOrder(a.priority) - priorityOrder(b.priority) || a.number - b.number);
}

function available(issue) {
  return issue?.state === "OPEN"
    && !issue.blockedBy.pageInfo.hasNextPage
    && issue.blockedBy.nodes.every((node) => node?.state === "CLOSED")
    && !issue.closedByPullRequestsReferences.pageInfo.hasNextPage
    && issue.closedByPullRequestsReferences.nodes.every((node) => node?.state === "CLOSED");
}

export async function readWorkSuggestions(anchor) {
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
