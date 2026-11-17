// Decides whether a master pull request may reuse the exact staging qualification.
// Appends `qualification=reuse` to GITHUB_OUTPUT only when every proof holds; any failure
// leaves full qualification in place.
import { appendFileSync } from "node:fs";
const env = process.env;
const sha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/u.test(value);
try {
  if (
    !sha(env.PR_HEAD_SHA) ||
    !sha(env.PR_BASE_SHA) ||
    env.SELECTED_SHA !== env.PR_HEAD_SHA ||
    !/^[1-9][0-9]*$/u.test(env.PR_NUMBER) ||
    !/^[\w.-]+\/[\w.-]+$/u.test(env.REPOSITORY) ||
    !env.API_TOKEN
  ) {
    throw new Error("incomplete event identity");
  }
  const server = new URL(env.SERVER_URL);
  const api = new URL(env.API_URL);
  if (
    api.origin !== server.origin ||
    api.username ||
    api.password ||
    api.search ||
    api.hash ||
    api.pathname.replace(/\/$/u, "") !== "/api/v1"
  )
    throw new Error("invalid API origin");
  const root = `${api.href.replace(/\/$/u, "")}/repos/${env.REPOSITORY}`;
  let requests = 0;
  const get = async (path) => {
    if (++requests > 9) throw new Error("proof request budget exceeded");
    const response = await fetch(`${root}${path}`, {
      headers: { Authorization: `token ${env.API_TOKEN}` },
      redirect: "error",
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) throw new Error("proof request unavailable");
    let size = 0;
    let text = "";
    const decoder = new TextDecoder();
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > 1048576) throw new Error("proof response too large");
      text += decoder.decode(chunk, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  };
  const current = (pr) =>
    pr.state === "open" &&
    pr.base?.ref === "master" &&
    pr.head?.ref === "staging" &&
    pr.base?.repo?.full_name === env.REPOSITORY &&
    pr.head?.repo?.full_name === env.REPOSITORY &&
    pr.base.sha === env.PR_BASE_SHA &&
    pr.head.sha === env.PR_HEAD_SHA;
  if (!current(await get(`/pulls/${env.PR_NUMBER}`))) throw new Error("changed PR context");
  const reverse = await get(`/compare/${env.PR_HEAD_SHA}...${env.PR_BASE_SHA}`);
  if (
    reverse.total_commits !== 0 ||
    !Array.isArray(reverse.commits) ||
    reverse.commits.length !== 0 ||
    !Array.isArray(reverse.files) ||
    reverse.files.length !== 0
  )
    throw new Error("base is not a verified ancestor");
  const runs = await get(
    `/actions/runs?event=push&status=success&ref=refs%2Fheads%2Fstaging&head_sha=${env.PR_HEAD_SHA}&workflow_id=ci.yml&limit=2`,
  );
  if (runs.total_count !== 1 || runs.workflow_runs?.length !== 1)
    throw new Error("ambiguous staging proof");
  const run = runs.workflow_runs[0];
  const payload = JSON.parse(run.event_payload);
  if (
    !Number.isSafeInteger(run.id) ||
    run.id <= 0 ||
    !Number.isSafeInteger(run.index_in_repo) ||
    run.index_in_repo <= 0 ||
    run.status !== "success" ||
    run.event !== "push" ||
    run.trigger_event !== "push" ||
    run.commit_sha !== env.PR_HEAD_SHA ||
    run.workflow_id !== "ci.yml" ||
    run.repository?.full_name !== env.REPOSITORY ||
    payload.ref !== "refs/heads/staging" ||
    payload.after !== env.PR_HEAD_SHA ||
    payload.repository?.full_name !== env.REPOSITORY
  )
    throw new Error("incompatible staging run");
  const runUrl = new URL(run.html_url);
  const runPath = `/${env.REPOSITORY}/actions/runs/${run.index_in_repo}`;
  if (
    runUrl.origin !== server.origin ||
    runUrl.pathname !== runPath ||
    runUrl.search ||
    runUrl.hash ||
    runUrl.username ||
    runUrl.password
  )
    throw new Error("invalid staging run identity");
  const completion = await get(`/commits/${env.PR_HEAD_SHA}/status?limit=100`);
  if (
    completion.sha !== env.PR_HEAD_SHA ||
    !Array.isArray(completion.statuses) ||
    completion.statuses.length > 100 ||
    completion.total_count !== completion.statuses.length
  )
    throw new Error("incomplete job receipts");
  const names = [
    "check",
    "pty",
    "Documentation",
    "Unicode 17 on Node 22.22.1",
    "Unicode 17 on Node 22.23.2",
    "rust",
    "Rust AddressSanitizer linkable corpus",
    "perf",
  ];
  const targets = new Set();
  for (const name of names) {
    const matches = completion.statuses.filter(
      (status) => status.context === `CI / ${name} (push)`,
    );
    const status = matches[0];
    if (
      matches.length !== 1 ||
      status.status !== "success" ||
      status.creator !== null ||
      !/^Successful in (?:[0-9]+[hms])+$/u.test(status.description) ||
      !/[1-9]/u.test(status.description)
    ) {
      throw new Error("unexecuted or unknown job receipt");
    }
    const target = new URL(status.target_url, server);
    const prefix = `${runPath}/jobs/`;
    if (
      target.origin !== server.origin ||
      !target.pathname.startsWith(prefix) ||
      !/^(?:0|[1-9][0-9]*)$/u.test(target.pathname.slice(prefix.length)) ||
      target.username ||
      target.password ||
      target.search ||
      target.hash ||
      targets.has(target.href)
    ) {
      throw new Error("job receipt belongs to another run");
    }
    targets.add(target.href);
  }
  const workflowPath = "/contents/.forgejo/workflows/ci.yml?ref=";
  const stagedWorkflow = await get(workflowPath + env.PR_HEAD_SHA);
  const trustedWorkflow = await get(workflowPath + env.PR_BASE_SHA);
  if (
    !sha(stagedWorkflow.sha) ||
    stagedWorkflow.sha !== trustedWorkflow.sha ||
    stagedWorkflow.type !== "file" ||
    trustedWorkflow.type !== "file"
  )
    throw new Error("workflow changed");
  if (!current(await get(`/pulls/${env.PR_NUMBER}`))) throw new Error("retargeted PR");
  appendFileSync(env.GITHUB_OUTPUT, "qualification=reuse\n");
} catch {
  console.error("Staging proof unavailable or incompatible; running full qualification");
}
