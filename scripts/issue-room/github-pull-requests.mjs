import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pullRequestFollowUps } from "./pull-request-watch.mjs";

const run = promisify(execFile);
const day = 24 * 60 * 60 * 1000;
const maxReadTime = 25000;
const pullFields = `
          number title url state isDraft createdAt updatedAt mergedAt headRefOid baseRefOid
          author { login }
          comments(last: 20) { totalCount nodes { id authorAssociation author { login } } }
          reviewThreads(first: 30) @include(if: $open) {
            totalCount
            nodes { id isResolved comments(first: 1) { nodes { id author { login } } } }
            pageInfo { hasNextPage }
          }
          mergeable @include(if: $open)
          mergeStateStatus @include(if: $open)
          mergeQueueEntry @include(if: $open) { id }
          latestReviews(last: 15) @include(if: $open) { nodes { id state bodyText author { login } commit { oid } } }
          reviewVerdicts: reviews(last: 30, states: [CHANGES_REQUESTED, APPROVED, DISMISSED]) @include(if: $open) {
            nodes { id state author { login } commit { oid } }
            pageInfo { hasPreviousPage }
          }
          reviewDecision @include(if: $open)
          reviewRequests(first: 10) @include(if: $open) { totalCount nodes { requestedReviewer { ... on User { login } ... on Team { slug } } } }
          commits(last: 1) @include(if: $open) { nodes { commit { statusCheckRollup { state } } } }
`;

export function githubPr(node, owner) {
  const unresolved = node.reviewThreads?.nodes.filter((thread) => thread && !thread.isResolved) ?? [];
  const author = node.author?.login?.toLowerCase();
  const coworker = (login) => Boolean(login && login.toLowerCase() !== author && !login.endsWith("[bot]"));
  const recentComments = node.comments.nodes ?? [];
  const lastAuthorComment = recentComments.findLastIndex((comment) => comment?.author?.login?.toLowerCase() === author);
  const conversation = recentComments.slice(lastAuthorComment + 1).filter((comment) => coworker(comment?.author?.login)
    && ["MEMBER", "COLLABORATOR", "OWNER"].includes(comment.authorAssociation));
  const requests = node.reviewRequests?.nodes ?? [];
  const requestedLogins = new Set(requests.map(({ requestedReviewer }) => requestedReviewer?.login?.toLowerCase()));
  const latestVerdicts = new Map((node.reviewVerdicts?.nodes ?? []).filter((review) => review?.author?.login)
    .map((review) => [review.author.login.toLowerCase(), review]));
  const reviewNotes = [...latestVerdicts.values(), ...(node.latestReviews?.nodes ?? []).filter((review) =>
    !node.reviewVerdicts || review?.state === "COMMENTED")].filter((review) => review
    && coworker(review.author?.login)
    && (review.state === "CHANGES_REQUESTED" || (review.state === "COMMENTED" && review.bodyText?.trim()))) ?? [];
  const actionableNotes = reviewNotes.filter((review) => review.state !== "CHANGES_REQUESTED" || !review.commit?.oid
    || review.commit.oid === node.headRefOid || !requestedLogins.has(review.author.login.toLowerCase()));
  const awaitingReReview = reviewNotes.some(({ state }) => state === "CHANGES_REQUESTED")
    && !actionableNotes.length && !unresolved.length && !conversation.length
    && !node.reviewThreads?.pageInfo.hasNextPage && !node.reviewVerdicts?.pageInfo.hasPreviousPage
    && Boolean(node.reviewThreads);
  const pr = {
    owner,
    head: node.headRefOid,
    base: node.baseRefOid,
    reviewKeys: [...unresolved.map(({ id, comments }) => comments.nodes[0]?.id ?? id), ...actionableNotes.map(({ id }) => id), ...conversation.map(({ id }) => id)],
    coworkerFeedback: Boolean(conversation.length || actionableNotes.length
      || unresolved.some(({ comments }) => coworker(comments.nodes[0]?.author?.login))),
    number: node.number,
    title: node.title,
    url: node.url,
    author: node.author?.login ?? null,
    isDraft: node.isDraft,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    mergedAt: node.mergedAt,
    comments: node.comments.totalCount,
    reviewThreads: node.reviewThreads?.totalCount ?? 0,
    reviewDecision: node.reviewDecision ?? null,
    awaitingReReview,
    reviewsRequested: node.reviewRequests?.totalCount ?? 0,
    requestedReviewers: (node.reviewRequests?.nodes ?? []).flatMap(({ requestedReviewer }) =>
      [requestedReviewer?.login ?? (requestedReviewer?.slug && new URL(node.url).pathname.split("/")[1] + "/" + requestedReviewer.slug)].filter(Boolean)),
    mergeable: node.mergeable ?? null,
    mergeState: node.mergeStateStatus ?? null,
    queuedForMerge: Boolean(node.mergeQueueEntry),
    checks: node.commits?.nodes[0]?.commit?.statusCheckRollup?.state ?? null,
    unresolvedThreads: unresolved.length > 0,
    moreThreads: Boolean(node.reviewThreads?.pageInfo.hasNextPage),
  };
  return { ...pr, followUps: pullRequestFollowUps(pr) };
}

async function pullRequestPage({ owner, name, numbers, open, deadline }) {
  const fields = numbers.map((number) => `pr${number}: pullRequest(number: ${number}) { ...RoomPull }`).join(" ");
  const query = `query($owner:String!,$name:String!,$open:Boolean!){
    viewer { login }
    repository(owner:$owner,name:$name){ ${fields} }
  }
  fragment RoomPull on PullRequest { ${pullFields} }`;
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("GitHub did not return the pull requests in time. Try refreshing.");
  const args = [
    "api", "graphql", "--hostname", "github.com", "-f", "query=" + query,
    "-f", "owner=" + owner, "-f", "name=" + name, "-F", "open=" + open,
  ];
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
    if (/rate limit/i.test(error.stderr ?? "")) {
      const repository = owner + "/" + name;
      const login = (await readGitHubLogin()).toLowerCase();
      const read = async (path) => JSON.parse((await run("gh", ["api", "--hostname", "github.com", path], {
        windowsHide: true, timeout: Math.min(remaining, 10000), maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: "1" },
      })).stdout);
      return (await Promise.all(numbers.map(async (number) => {
        const pr = await read(`repos/${repository}/pulls/${number}`);
        if (pr.user?.login?.toLowerCase() !== login || (open ? pr.state !== "open" : !pr.merged)) return null;
        const [reviews, comments] = open ? await Promise.all([
          read(`repos/${repository}/pulls/${number}/reviews?per_page=100`),
          read(`repos/${repository}/issues/${number}/comments?per_page=100`),
        ]) : [[], []];
        const latest = new Map();
        for (const review of reviews) {
          if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)) latest.set(review.user?.login, review);
        }
        const requested = [...(pr.requested_reviewers ?? []).map(({ login }) => ({ login })), ...(pr.requested_teams ?? []).map(({ slug }) => ({ slug }))];
        return { number, title: pr.title, url: pr.html_url, state: pr.merged ? "MERGED" : "OPEN", author: { login },
          isDraft: pr.draft, headRefOid: pr.head.sha, baseRefOid: pr.base.sha, createdAt: pr.created_at,
          updatedAt: pr.updated_at, mergedAt: pr.merged_at, mergeable: pr.mergeable === false && pr.mergeable_state === "dirty" ? "CONFLICTING" : null,
          mergeStateStatus: pr.mergeable_state?.toUpperCase(),
          reviewDecision: [...latest.values()].some(({ state }) => state === "CHANGES_REQUESTED") ? "CHANGES_REQUESTED" : null,
          reviewRequests: { totalCount: requested.length, nodes: requested.map((requestedReviewer) => ({ requestedReviewer })) },
          latestReviews: { nodes: [...latest.values(), ...reviews.filter(({ state }) => state === "COMMENTED")].map((review) =>
            ({ id: review.node_id, author: review.user, state: review.state, bodyText: review.body, commit: { oid: review.commit_id } })) },
          comments: { totalCount: pr.comments, nodes: comments.map((comment) =>
            ({ id: comment.node_id, author: comment.user, authorAssociation: comment.author_association })) },
        };
      }))).filter(Boolean);
    }
    if (!error.stdout) throw new Error("Could not read pull requests from GitHub. Check that GitHub CLI is signed in and has access to this repository.");
    stdout = error.stdout;
  }
  try {
    const result = JSON.parse(stdout);
    const nodes = result.data?.repository;
    const login = result.data?.viewer?.login?.toLowerCase();
    if (!nodes || !login || result.errors?.some(({ type }) => type !== "NOT_FOUND")) {
      throw new Error("Invalid pull request page.");
    }
    return Object.values(nodes).filter((node) => node?.author?.login?.toLowerCase() === login);
  } catch {
    throw new Error("GitHub returned incomplete pull request data. Try refreshing.");
  }
}

export async function readPullRequests(repository, owners, { now = new Date(), scope = "open" } = {}) {
  const slug = typeof repository === "string" ? repository.match(/^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([\w.-]{1,100})$/) : null;
  if (!slug || [".", ".."].includes(slug[2])) throw new Error("Link a GitHub repository before loading pull requests.");
  const [, owner, name] = slug;
  const since = now.getTime() - 30 * day;
  const deadline = Date.now() + maxReadTime;
  const prefix = "https://github.com/" + repository.toLowerCase() + "/pull/";
  const numbers = [...owners.keys()].filter((url) => url.startsWith(prefix))
    .map((url) => Number(url.slice(prefix.length)))
    .filter((number) => Number.isSafeInteger(number) && number > 0);
  const open = [];
  const merged = [];
  for (let index = 0; index < numbers.length; index += 25) {
    const rows = await pullRequestPage({ owner, name, numbers: numbers.slice(index, index + 25), open: scope === "open", deadline });
    for (const node of rows) {
      const agent = owners.get(node.url.toLowerCase());
      if (!agent) continue;
      if (scope === "open" && node.state === "OPEN") open.push(githubPr(node, agent));
      if (scope === "merged" && node.state === "MERGED" && Date.parse(node.mergedAt) >= since) merged.push(githubPr(node, agent));
    }
  }
  open.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.number - a.number);
  merged.sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt) || b.number - a.number);
  return {
    repository,
    updatedAt: now.toISOString(),
    mergedSince: new Date(since).toISOString(),
    open,
    merged,
  };
}

export async function readRoomIssues(repository, tickets) {
  const [owner, name] = repository.split("/");
  const number = (url) => Number(url.split("/").at(-1));
  const fields = tickets.flatMap(({ url, pr }) => {
    const id = number(url);
    const pull = pr && number(pr);
    return [
      `issue${id}: issue(number:${id}) { title assignees(first:20) { nodes { login } } closedByPullRequestsReferences(first:10, includeClosedPrs:true) { nodes { url state isDraft headRefOid author { login } } pageInfo { hasNextPage } } }`,
      ...(pull ? [`linked${id}: pullRequest(number:${pull}) { url state isDraft headRefOid }`] : []),
    ];
  }).join(" ");
  const response = await run("gh", [
    "api", "graphql", "--hostname", "github.com", "-f",
    "query=query($owner:String!,$name:String!){viewer{login} repository(owner:$owner,name:$name){" + fields + "}}",
    "-f", "owner=" + owner, "-f", "name=" + name,
  ], { windowsHide: true, timeout: 10000, maxBuffer: 128 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: "1" } }).catch(async (error) => {
    if (!/rate limit/i.test(error.stderr ?? "")) throw error;
    return null;
  });
  if (!response) {
    const results = await Promise.allSettled(tickets.map(async ({ url, pr }) => {
      const { stdout } = await run("gh", ["api", "--hostname", "github.com", "repos/" + repository + "/issues/" + number(url),
        "--jq", "{title, assignees: [.assignees[].login]}"], {
        windowsHide: true, timeout: 10000, maxBuffer: 8192, env: { ...process.env, GH_PROMPT_DISABLED: "1" },
      });
      const pull = pr && await readPullHead(repository, number(pr)).catch(() => null);
      return { url, ...JSON.parse(stdout), pr: pull ? {
        url: pr, state: pull.merged ? "MERGED" : pull.state.toUpperCase(), isDraft: pull.draft, headRefOid: pull.head,
      } : undefined };
    }));
    return results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  }
  const { stdout } = response;
  const { data, errors } = JSON.parse(stdout);
  if (!data?.repository || errors?.length) throw new Error("GitHub returned incomplete issue data.");
  return tickets.flatMap(({ url, pr }) => {
    const id = number(url);
    const issue = data.repository["issue" + id];
    if (!issue) return [];
    const pulls = issue.closedByPullRequestsReferences;
    const owned = pulls.nodes.filter((entry) => entry?.author?.login === data.viewer?.login
      && (entry.state === "MERGED" || (entry.state === "OPEN" && !entry.isDraft)));
    const linked = pr ? data.repository["linked" + id] : !pulls.pageInfo.hasNextPage && owned.length === 1 ? owned[0] : undefined;
    return [{ url, title: issue.title, pr: linked, assignees: issue.assignees.nodes.map(({ login }) => login) }];
  });
}

export async function readRoomReference(repository, number, kind) {
  const [owner, name] = repository.split("/");
  const field = kind === "pull" ? "pullRequest" : "issue";
  const details = kind === "pull"
    ? "id headRefOid isDraft mergeQueueEntry{id} reviewDecision mergeStateStatus reviewThreads(first:30){nodes{isResolved} pageInfo{hasNextPage}} commits(last:1){nodes{commit{statusCheckRollup{state}}}}"
    : "assignees(first:10){nodes{login}} blockedBy(first:10){nodes{number title url state}}";
  const { stdout } = await run("gh", ["api", "graphql", "--hostname", "github.com", "-f",
    "query=query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){item:" + field
      + "(number:$number){title state author{login} " + details + "}}}",
    "-f", "owner=" + owner, "-f", "name=" + name, "-F", "number=" + number,
  ], { windowsHide: true, timeout: 12000, maxBuffer: 128 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: "1" } });
  const item = JSON.parse(stdout).data?.repository?.item;
  if (!item) throw new Error("GitHub did not return this item.");
  return {
    title: item.title, state: item.state, author: item.author?.login,
    assignees: item.assignees?.nodes.map(({ login }) => login),
    blockers: item.blockedBy?.nodes.filter(({ state }) => state === "OPEN"),
    checks: item.commits?.nodes[0]?.commit?.statusCheckRollup?.state,
    review: item.reviewDecision, merge: item.mergeStateStatus, draft: item.isDraft, head: item.headRefOid,
    id: item.id, queuedForMerge: Boolean(item.mergeQueueEntry),
    unresolved: item.reviewThreads?.nodes.filter(({ isResolved }) => !isResolved).length,
    moreThreads: item.reviewThreads?.pageInfo.hasNextPage,
  };
}

export async function requestGitHubReview(repository, number, reviewer) {
  const name = /^(?:@)?([a-z\d][a-z\d-]{0,38})(?:\/([a-z\d][a-z\d-]{0,99}))?$/i.exec(reviewer?.trim?.() ?? "");
  if (!name || (name[2] && name[1].toLowerCase() !== repository.split("/")[0].toLowerCase())) {
    throw new Error("Enter a GitHub username or a team in this repository’s organization.");
  }
  const field = name[2] ? "team_reviewers[]=" + name[2] : "reviewers[]=" + name[1];
  await run("gh", ["api", "--hostname", "github.com", "--method", "POST",
    `repos/${repository}/pulls/${number}/requested_reviewers`, "-f", field],
  { windowsHide: true, timeout: 12000, maxBuffer: 128 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: "1" } });
}

export async function requestAuditedCadeReview(number, commit) {
  const repository = "pumpcade/cade-v2-monorepo";
  const pull = await readPullHead(repository, number);
  if (pull.state !== "open" || pull.draft || pull.head !== commit) return false;
  if (pull.author === "gnarcade" || pull.requested.includes("gnarcade")) return true;
  const options = { windowsHide: true, timeout: 10000, maxBuffer: 4096, env: { ...process.env, GH_PROMPT_DISABLED: "1" } };
  const { stdout } = await run("gh", ["api", "--hostname", "github.com", "--paginate", "--slurp",
    `repos/${repository}/pulls/${number}/reviews?per_page=100`, "--jq",
    '[.[][] | select(.user.login == "gnarcade" and .state == "APPROVED") | .commit_id] | unique'], { ...options, maxBuffer: 128 * 1024 });
  const current = await readPullHead(repository, number);
  if (current.state !== "open" || current.draft || current.head !== commit) return false;
  if (!current.requested.includes("gnarcade") && !JSON.parse(stdout).includes(commit)) {
    await requestGitHubReview(repository, number, "gnarcade");
  }
  return true;
}

export async function enqueueGitHubPullRequest(id, head) {
  const { stdout } = await run("gh", ["api", "graphql", "--hostname", "github.com", "-f",
    "query=mutation($id:ID!,$head:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$id,expectedHeadOid:$head}){mergeQueueEntry{id}}}",
    "-f", "id=" + id, "-f", "head=" + head],
  { windowsHide: true, timeout: 12000, maxBuffer: 128 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: "1" } });
  if (!JSON.parse(stdout).data?.enqueuePullRequest?.mergeQueueEntry?.id) throw new Error("GitHub did not confirm the merge queue entry.");
}

export async function readPullHead(repository, number) {
  const { stdout } = await run("gh", ["api", "--hostname", "github.com", "repos/" + repository + "/pulls/" + number,
    "--jq", '{ state, draft, merged, head: .head.sha, author: .user.login, requested: [.requested_reviewers[].login] }'], {
    windowsHide: true, timeout: 10000, maxBuffer: 4096, env: { ...process.env, GH_PROMPT_DISABLED: "1" },
  });
  const pull = JSON.parse(stdout);
  if (!/^[a-f0-9]{40}$/i.test(pull.head ?? "")) throw new Error("GitHub did not return the PR head.");
  return pull;
}

export async function readFixIssueContext(repository, number) {
  const { stdout } = await run("gh", ["api", "--hostname", "github.com", "repos/" + repository + "/issues/" + number,
    "--jq", ".body // \"\""], {
    windowsHide: true, timeout: 10000, maxBuffer: 128 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: "1" },
  });
  return stdout.trim().slice(0, 6000);
}

export async function readIssueAssignment(url) {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/([1-9]\d*)$/i.exec(url);
  if (!match) throw new Error("Choose a valid GitHub issue.");
  const { stdout } = await run("gh", ["api", "--hostname", "github.com",
    "repos/" + match[1] + "/issues/" + match[2], "--jq", "{ title, state, assignees: [.assignees[].login], pull_request }"], {
    windowsHide: true, timeout: 10000, maxBuffer: 8192, env: { ...process.env, GH_PROMPT_DISABLED: "1" },
  }).catch((error) => {
    if (/HTTP 404\b/i.test(error.stderr ?? "")) return { stdout: "null" };
    throw error;
  });
  return JSON.parse(stdout);
}

export async function readGitHubLogin() {
  const { stdout } = await run("gh", ["api", "--hostname", "github.com", "user", "--jq", ".login"], {
    windowsHide: true, timeout: 10000, maxBuffer: 4096, env: { ...process.env, GH_PROMPT_DISABLED: "1" },
  });
  return stdout.trim();
}

export async function readReviewPatch(repository, number) {
  const { stdout } = await run("gh", ["api", "--hostname", "github.com", "repos/" + repository + "/pulls/" + number,
    "--header", "Accept: application/vnd.github.v3.diff"],
    { windowsHide: true, timeout: 15000, maxBuffer: 512 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: "1" } });
  if (stdout.length > 48000) throw new Error("This diff is too large for an isolated Claude review.");
  return stdout;
}
