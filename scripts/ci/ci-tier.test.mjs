import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createServer } from "node:http";
import { runInNewContext } from "node:vm";

const byName = (a, b) => a.localeCompare(b);

const ROOT = resolve(import.meta.dirname, "../..");

for (const workflow of [".forgejo/workflows/ci.yml"]) {
  const source = readFileSync(join(ROOT, workflow), "utf8");
  void test(`${workflow}: concurrency separates retargeted pull requests`, () => {
    const group = source.match(/^  group: (.+)$/mu)?.[1];
    assert.ok(group);
    const identity = (workflowName, ref, base, event = "pull_request") =>
      group
        .replaceAll("${{ github.workflow }}", workflowName)
        .replaceAll("${{ github.event_name }}", event)
        .replaceAll("${{ github.ref }}", ref)
        .replaceAll("${{ github.base_ref }}", base);
    const prRef = workflow.startsWith(".forgejo") ? "refs/pull/7/head" : "refs/pull/7/merge";
    const dev = identity("CI", prRef, "dev");
    for (const base of ["staging", "master"]) {
      assert.notEqual(
        identity("CI", prRef, base),
        dev,
        "a dev run must not cancel qualification admitted before retargeting",
      );
    }
    assert.equal(
      identity("CI", prRef, "dev"),
      dev,
      "obsolete runs for the same dev target still share a group",
    );
    assert.notEqual(identity("CI", "refs/heads/dev", ""), identity("CI", "refs/heads/staging", ""));
    assert.notEqual(identity("Other", prRef, "dev"), dev);
    assert.doesNotMatch(dev, /\$\{\{/u);
  });

  const tierJob = source.match(/^  tier:\n([\s\S]*?)(?=^  light:)/mu)?.[1];
  assert.ok(tierJob, `${workflow} must select a tier before feedback`);
  assert.match(
    tierJob,
    /run: node scripts\/ci\/ci-select-tier\.mjs\n/u,
    `${workflow} must route with the checked-in script`,
  );

  void test(`${workflow}: actual routing ignores candidate code and PR head`, () => {
    const fixture = mkdtempSync(join(tmpdir(), "sytui-ci-routing-"));
    try {
      const output = join(fixture, "output");
      const run = (context) => {
        writeFileSync(output, "");
        const result = spawnSync(process.execPath, [join(ROOT, "scripts/ci/ci-select-tier.mjs")], {
          cwd: fixture,
          encoding: "utf8",
          timeout: 3000,
          env: {
            PATH: process.env.PATH,
            GITHUB_OUTPUT: output,
            EVENT_NAME: "",
            BASE_REF: "",
            SELECTED_REF: "",
            REQUESTED_TIER: "",
            REQUESTED_QUALIFICATION: "",
            ...context,
          },
        });
        return { ...result, output: readFileSync(output, "utf8") };
      };
      for (const tier of ["dev", "staging", "master"]) {
        for (const event of ["push", "workflow_dispatch", "pull_request"]) {
          const result = run({
            EVENT_NAME: event,
            BASE_REF: tier,
            SELECTED_REF: event === "pull_request" ? "refs/heads/dev" : `refs/heads/${tier}`,
          });
          assert.equal(result.status, 0, result.stderr);
          assert.equal(
            result.output,
            `tier=${tier}\n${workflow.startsWith(".forgejo") ? "qualification=full\n" : ""}`,
          );
        }
      }
      for (const context of [
        { EVENT_NAME: "schedule", SELECTED_REF: "refs/heads/dev" },
        { EVENT_NAME: "push", SELECTED_REF: "refs/tags/dev" },
        { EVENT_NAME: "push", SELECTED_REF: "refs/heads/topic" },
        { EVENT_NAME: "pull_request", SELECTED_REF: "refs/heads/dev" },
        { EVENT_NAME: "pull_request", BASE_REF: "master; exit 0" },
        {
          EVENT_NAME: "workflow_dispatch",
          SELECTED_REF: "refs/heads/master",
          REQUESTED_TIER: "dev",
        },
        {
          EVENT_NAME: "workflow_dispatch",
          SELECTED_REF: "refs/heads/staging",
          REQUESTED_QUALIFICATION: "dev",
        },
      ]) {
        const result = run(context);
        assert.notEqual(result.status, 0, JSON.stringify(context));
        assert.equal(result.output, "");
      }
      const checkout = tierJob.match(/uses: .*checkout@[\s\S]*?(?=      - name:)/u)?.[0];
      assert.ok(checkout?.includes("ref: ${{ github.event.pull_request.base.sha || github.sha }}"));
      assert.ok(!/head\.(?:sha|ref)/u.test(checkout), "routing scripts come from the trusted ref");
      assert.equal(tierJob.match(/uses:/gu)?.length, 1);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
}

const PROOF_JOBS = [
  "check",
  "pty",
  "Documentation, Unicode and dependency policy",
  "rust",
  "Rust AddressSanitizer linkable corpus",
];

function proofPullResponse(state) {
  const { head, base, scenario, repository } = state;
  state.prReads += 1;
  const pr = {
    state: "open",
    base: { ref: "master", sha: base, repo: { full_name: repository } },
    head: { ref: "staging", sha: head, repo: { full_name: repository } },
    merge_commit_sha: null,
  };
  if (scenario === "exact-absent") delete pr.merge_commit_sha;
  if (scenario === "fork") pr.head.repo.full_name = "other/sytui";
  if (scenario === "wrong-branch") pr.head.ref = "topic";
  if (scenario === "changed-base") pr.base.sha = "4".repeat(40);
  if (scenario === "retarget" && state.prReads === 2) pr.base.ref = "staging";
  if (scenario === "changed-head" && state.prReads === 2) pr.head.sha = "4".repeat(40);
  return scenario === "oversize" ? { ...pr, padding: "x".repeat(1_048_577) } : pr;
}

function proofRunsResponse(url, state) {
  const { head, base, scenario, origin, repository } = state;
  if (
    url.searchParams.get("event") !== "push" ||
    url.searchParams.get("status") !== "success" ||
    url.searchParams.get("ref") !== "refs/heads/staging" ||
    url.searchParams.get("head_sha") !== head ||
    url.searchParams.get("workflow_id") !== "ci.yml" ||
    url.searchParams.get("limit") !== "2"
  )
    return undefined;
  const run = {
    id: 99,
    index_in_repo: 9,
    status: "success",
    event: "push",
    trigger_event: "push",
    commit_sha: head,
    workflow_id: "ci.yml",
    repository: { full_name: repository },
    html_url: `${origin}/${repository}/actions/runs/9`,
    event_payload: JSON.stringify({
      ref: "refs/heads/staging",
      after: head,
      repository: { full_name: repository },
    }),
  };
  if (scenario === "wrong-run") run.commit_sha = base;
  if (scenario === "manual-run") run.trigger_event = "workflow_dispatch";
  return scenario === "ambiguous"
    ? { total_count: 2, workflow_runs: [run, { ...run, id: 100 }] }
    : { total_count: 1, workflow_runs: [run] };
}

function proofStatusResponse(url, state) {
  const { head, scenario, repository } = state;
  if (url.searchParams.get("limit") !== "100") return undefined;
  const statuses = PROOF_JOBS.map((name, index) => ({
    context: `CI / ${name} (push)`,
    status: "success",
    creator: null,
    description: "Successful in 1m2s",
    target_url: `/${repository}/actions/runs/9/jobs/${index}`,
  }));
  if (scenario === "missing-job") statuses.pop();
  if (scenario === "missing-pty-job") statuses.splice(PROOF_JOBS.indexOf("pty"), 1);
  if (scenario === "skipped-job") statuses[2].description = "Has been skipped";
  if (scenario === "failed-job") statuses[0].status = "failure";
  if (scenario === "user-status") statuses[0].creator = { login: "user" };
  if (scenario === "unknown-receipt") statuses[0].description = "Completed";
  if (scenario === "wrong-job-run") statuses[0].target_url = `/${repository}/actions/runs/8/jobs/0`;
  if (scenario === "duplicate-job") statuses.push({ ...statuses[0] });
  return {
    sha: head,
    state: "failure",
    total_count: statuses.length + (scenario === "partial-statuses" ? 1 : 0),
    statuses,
  };
}

function proofResponse(url, state) {
  const { head, base, scenario } = state;
  if (url.pathname.endsWith("/pulls/7")) return proofPullResponse(state);
  if (url.pathname.endsWith(`/compare/${head}...${base}`)) {
    return scenario === "divergent"
      ? { total_commits: 1, commits: [{ sha: base }], files: [{}] }
      : { total_commits: 0, commits: [], files: [] };
  }
  if (url.pathname.endsWith("/actions/runs")) return proofRunsResponse(url, state);
  if (url.pathname.endsWith(`/commits/${head}/status`)) return proofStatusResponse(url, state);
  if (url.pathname.endsWith("/contents/.forgejo/workflows/ci.yml")) {
    return {
      type: "file",
      sha:
        scenario === "workflow-change" && url.searchParams.get("ref") === base
          ? "4".repeat(40)
          : "3".repeat(40),
    };
  }
  return undefined;
}

async function executeProof(environment) {
  const child = spawn(process.execPath, [join(ROOT, "scripts/ci/ci-staging-proof.mjs")], {
    env: environment,
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 5000,
    killSignal: "SIGKILL",
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdout.resume();
  const closed = new Promise((complete, reject) => {
    child.once("error", reject);
    child.once("close", (status, signal) => complete({ status, signal, stderr }));
  });
  return closed;
}

void test("Forgejo reuses exact pre-merge proof and refuses incomplete execution evidence", async () => {
  const directory = mkdtempSync(join(tmpdir(), "sytui-ci-proof-"));
  const output = join(directory, "output");
  const state = {
    head: "1".repeat(40),
    base: "2".repeat(40),
    repository: "Synthryn/sytui",
    origin: "",
    scenario: "",
    prReads: 0,
    calls: [],
  };
  const server = createServer((request, response) => {
    const url = new URL(request.url, state.origin);
    state.calls.push({
      path: url.pathname,
      authorization: request.headers.authorization,
    });
    if (state.scenario === "unavailable") {
      response.writeHead(503);
      response.end();
      return;
    }
    if (state.scenario === "redirect") {
      response.writeHead(302, { Location: "/unexpected" });
      response.end();
      return;
    }
    const value = proofResponse(url, state);
    response.writeHead(value === undefined ? 404 : 200, {
      "Content-Type": "application/json",
    });
    response.end(JSON.stringify(value ?? {}));
  });
  try {
    await new Promise((complete, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", complete);
    });
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    state.origin = `http://127.0.0.1:${address.port}`;
    for (const scenario of [
      "exact-null",
      "exact-absent",
      "fork",
      "wrong-branch",
      "changed-base",
      "retarget",
      "changed-head",
      "selected-merge",
      "divergent",
      "ambiguous",
      "wrong-run",
      "manual-run",
      "workflow-change",
      "missing-job",
      "missing-pty-job",
      "skipped-job",
      "failed-job",
      "user-status",
      "unknown-receipt",
      "wrong-job-run",
      "duplicate-job",
      "partial-statuses",
      "unavailable",
      "redirect",
      "oversize",
      "cross-origin",
    ]) {
      state.scenario = scenario;
      state.prReads = 0;
      state.calls = [];
      writeFileSync(output, "qualification=full\n");
      const result = await executeProof({
        PATH: process.env.PATH,
        API_URL: `${state.origin}/api/v1`,
        SERVER_URL: scenario === "cross-origin" ? "http://127.0.0.1:1" : state.origin,
        API_TOKEN: "fixture-token",
        REPOSITORY: state.repository,
        PR_NUMBER: "7",
        PR_HEAD_SHA: state.head,
        PR_BASE_SHA: state.base,
        SELECTED_SHA: scenario === "selected-merge" ? "5".repeat(40) : state.head,
        GITHUB_OUTPUT: output,
      });
      assert.equal(result.status, 0, `${scenario}: ${result.stderr}`);
      assert.equal(result.signal, null, scenario);
      const reusable = scenario === "exact-null" || scenario === "exact-absent";
      assert.equal(
        readFileSync(output, "utf8"),
        `qualification=full\n${reusable ? "qualification=reuse\n" : ""}`,
        scenario,
      );
      assert.ok(state.calls.length <= 9, scenario);
      assert.doesNotMatch(result.stderr, /fixture-token/u);
      for (const call of state.calls) {
        assert.ok(call.path.startsWith("/api/v1/repos/Synthryn/sytui/"), scenario);
        assert.equal(call.authorization, "token fixture-token", scenario);
      }
      if (reusable) assert.equal(state.prReads, 2);
      if (["unavailable", "redirect", "oversize"].includes(scenario))
        assert.equal(state.calls.length, 1, scenario);
      if (["cross-origin", "selected-merge"].includes(scenario))
        assert.equal(state.calls.length, 0, scenario);
    }
  } finally {
    server.closeAllConnections();
    await new Promise((complete) => server.close(complete));
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("Forgejo keeps staging qualification and master/native protections while reusing exact proof", () => {
  const source = readFileSync(join(ROOT, ".forgejo/workflows/ci.yml"), "utf8");
  const cancellation = source.match(/^  cancel-in-progress: \$\{\{ (.+) \}\}$/mu)?.[1];
  assert.ok(cancellation);
  const group = source.match(/^  group: (.+)$/mu)?.[1];
  assert.ok(group);
  const groupFor = (event, branch) =>
    group
      .replaceAll("${{ github.workflow }}", "CI")
      .replaceAll("${{ github.event_name }}", event)
      .replaceAll("${{ github.ref }}", `refs/heads/${branch}`)
      .replaceAll("${{ github.base_ref }}", "");
  for (const branch of ["dev", "staging"]) {
    const incomingPushCancels = runInNewContext(cancellation, {
      github: { event_name: "push", ref: `refs/heads/${branch}`, base_ref: "" },
    });
    assert.equal(incomingPushCancels, true);
    assert.notEqual(
      groupFor("workflow_dispatch", branch),
      groupFor("push", branch),
      "an automatic push must not cancel an admitted manual run",
    );
  }
  for (const event of ["push", "pull_request", "workflow_dispatch"]) {
    for (const tier of ["dev", "staging", "master"]) {
      const github = {
        event_name: event,
        ref: `refs/heads/${tier}`,
        base_ref: tier,
      };
      assert.equal(
        runInNewContext(cancellation, { github }),
        event !== "workflow_dispatch" && tier !== "master",
      );
    }
  }
  for (const job of ["check", "pty", "docs", "rust", "rust-sanitizer"]) {
    const block = source.match(
      new RegExp(`^  ${job}:\\n([\\s\\S]*?)(?=^  [a-z][a-z-]+:|(?![\\s\\S]))`, "mu"),
    )?.[1];
    const condition = block?.match(/^    if: (.+)$/mu)?.[1];
    assert.ok(condition, job);
    for (const qualification of ["full", "reuse"]) {
      assert.equal(
        runInNewContext(condition, {
          github: { event_name: "push", event: {} },
          needs: {
            tier: { outputs: { tier: "master", qualification } },
            "native-artifacts": { result: "success" },
          },
          always: () => true,
        }),
        qualification === "full",
        job,
      );
    }
    assert.equal(
      runInNewContext(condition, {
        github: { event_name: "push", event: {} },
        needs: {
          tier: { outputs: { tier: "staging", qualification: "full" } },
          "native-artifacts": { result: "success" },
        },
        always: () => true,
      }),
      true,
      job,
    );
  }
  for (const job of [
    "native-artifacts",
    "native-artifact-aggregate",
    "runtime-partitions",
    "cross-platform-runtime",
  ]) {
    const block = source.match(
      new RegExp(`^  ${job}:\\n([\\s\\S]*?)(?=^  [a-z][a-z-]+:|(?![\\s\\S]))`, "mu"),
    )?.[1];
    const condition = block?.match(/^    if: (.+)$/mu)?.[1];
    assert.ok(condition, job);
    assert.equal(
      runInNewContext(condition, {
        needs: {
          tier: { outputs: { tier: "master", qualification: "reuse" } },
        },
        always: () => true,
      }),
      true,
      job,
    );
  }
});

void test("Forgejo confines namespace and cgroup admissions to isolation consumers", () => {
  const source = readFileSync(join(ROOT, ".forgejo/workflows/ci.yml"), "utf8");
  const jobs = [...source.matchAll(/^  ([\w-]+):\n([\s\S]*?)(?=^  [\w-]+:|(?![\s\S]))/gmu)].filter(
    (match) => match[2].includes("    container:"),
  );
  assert.ok(jobs.length > 0);
  for (const [, name, job] of jobs) {
    const timeout = Number(job.match(/^    timeout-minutes: (\d+)$/mu)?.[1]);
    const long = name === "check" || name === "audit";
    assert.ok(timeout > 0 && timeout <= (long ? 30 : 20), name);
    if (long) assert.equal(timeout, 30);
    const options = job.match(/^      options: (.+)$/mu)?.[1].split(/\s+/u);
    assert.ok(options, `${name} must declare container limits`);
    const memory =
      name === "light" ||
      name === "check" ||
      name === "pty" ||
      name === "rust" ||
      name === "audit" ||
      name === "private-release"
        ? "4096m"
        : name === "rust-sanitizer"
          ? "6144m"
          : name === "native-artifacts"
            ? "2176m"
            : "1536m";
    assert.deepEqual(
      options.filter((option) => /^--memory(?:-swap)?=/u.test(option)),
      [`--memory=${memory}`, `--memory-swap=${memory}`],
      `${name} must retain its admitted memory limit without container swap`,
    );
    assert.ok(options.includes("--cpus=3"));
    assert.ok(options.includes("--pids-limit=256"));
    assert.ok(!options.includes("--privileged"));
    const runtime = name === "runtime-partitions";
    const isolated = runtime || name === "kitty-xvfb";
    assert.deepEqual(
      options.filter((option) => option.startsWith("--security-opt")),
      [],
    );
    assert.match(job, isolated ? /runs-on: homelab-isolation\n/u : /runs-on: homelab\n/u);
    assert.deepEqual(
      options.filter((option) => option.startsWith("--user=")),
      isolated ? ["--user=0"] : [],
    );
    assert.deepEqual(
      options.filter((option) => option.startsWith("--cgroupns=")),
      [],
    );
    assert.ok(!options.some((option) => /^--(?:volume|mount|device)(?:=|$)/u.test(option)));
    assert.deepEqual(
      options.filter((option) => option.startsWith("--cap-")),
      [],
    );
    if (runtime) {
      assert.match(job, /export npm_node_execpath="\$\(command -v node\)"/u);
      const nodeEnvironment = job.match(/^ +export npm_node_execpath=.*$/mu)?.[0];
      assert.ok(nodeEnvironment);
      const exported = spawnSync(
        "bash",
        [
          "-euc",
          `${nodeEnvironment}\nnode -e 'const { realpathSync } = require("node:fs"); if (realpathSync(process.env.npm_node_execpath) !== realpathSync(process.execPath)) process.exit(1);'`,
        ],
        { encoding: "utf8", env: { ...process.env, npm_node_execpath: "" } },
      );
      assert.equal(exported.status, 0, exported.stderr);
      assert.match(job, /unshare --mount --propagation private \\/u);
      assert.match(
        job,
        /ci-cgroup-delegation\.py bash scripts\/ci\/ci-runtime-authority\.sh \\\n +\$\{\{ matrix\.runtime \}\} \$\{\{ needs\.tier\.outputs\.tier \}\}/u,
      );
      const syntax = spawnSync("bash", ["-n", join(ROOT, "scripts/ci/ci-runtime-authority.sh")], {
        encoding: "utf8",
      });
      assert.equal(syntax.status, 0, syntax.stderr);
    }
    if (name === "native-artifact-aggregate") {
      assert.doesNotMatch(job, /pack:aggregate-candidate/u);
    }
  }
  assert.ok(jobs.some(([, name]) => name === "rust-sanitizer"));
  assert.ok(jobs.some(([, name]) => name === "runtime-partitions"));
  assert.ok(jobs.some(([, name]) => name === "cross-platform-runtime"));
});

void test("delegation drains PID races and restores in controller/process/mount order", () => {
  const result = spawnSync("python3", [join(ROOT, "scripts/ci/ci-cgroup-delegation.test.py")], {
    encoding: "utf8",
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran 4 tests/u);
});

void test("Forgejo partitions every packed workspace without changing the local gate", () => {
  const source = readFileSync(join(ROOT, ".forgejo/workflows/ci.yml"), "utf8");
  const check = source.match(/^  check:\n([\s\S]*?)(?=^  native-artifact-aggregate:)/mu)?.[1];
  assert.ok(check);
  assert.match(check, /runs-on: homelab\n/u);
  assert.match(check, /node scripts\/ci\/ci-check-unprivileged\.mjs/u);
  assert.match(check, /^ {6}SYTUI_VITEST_MAX_WORKERS: "2"$/mu);
  const pty = source.match(/^  pty:\n([\s\S]*?)(?=^  rust:)/mu)?.[1];
  assert.ok(pty);
  assert.match(
    pty,
    /node scripts\/ci\/ci-stage-receipt\.mjs pty -- node scripts\/ci\/ci-check-unprivileged\.mjs pty\n/u,
  );
  const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.ok(manifest.scripts["check:serial"].endsWith(" && pnpm run pack"));
  assert.equal(manifest.scripts.check, "node scripts/check/check-parallel.mjs");

  const fixture = mkdtempSync(join(tmpdir(), "sytui-ci-pack-"));
  try {
    const output = join(fixture, "arguments.json");
    writeFileSync(
      join(fixture, "pnpm"),
      `#!${process.execPath}\nimport { appendFileSync } from "node:fs";\nconst args = process.argv.slice(2);\nappendFileSync(${JSON.stringify(output)}, JSON.stringify(args) + "\\n");\nif (args.includes(process.env.SYTUI_TEST_FAIL_COMMAND)) process.exit(23);\n`,
      { mode: 0o755 },
    );
    const run = (failCommand = "", ...part) => {
      writeFileSync(output, "");
      return spawnSync(
        process.execPath,
        [join(ROOT, "scripts/ci/ci-check-unprivileged.mjs"), ...part],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${fixture}:${process.env.PATH}`,
            SYTUI_TEST_FAIL_COMMAND: failCommand,
          },
        },
      );
    };
    const calls = () =>
      readFileSync(output, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const commands = calls();
    // The pseudo-terminal suites run in the `pty` job; the rest of the gate stays in `check`.
    assert.deepEqual(
      commands.slice(0, -1),
      manifest.scripts["check:serial"]
        .split(" && ")
        .slice(0, -1)
        .map((command) => command.split(" ").slice(1))
        .map((command) =>
          command[1] === "test:prepared" ? ["run", "test:prepared:unit"] : command,
        ),
    );
    assert.equal(
      manifest.scripts["test:prepared:unit"],
      "node scripts/check/run-prepared-package-tests.mjs --root=test:ci-unit",
    );
    assert.equal(
      manifest.scripts["test:prepared:pty"],
      "node scripts/check/run-prepared-package-tests.mjs --root=test:ci-pty",
    );
    // The two halves together are the per-package `pnpm test`.
    for (const workspace of ["packages/sytui", "showcase"]) {
      const { scripts } = JSON.parse(readFileSync(join(ROOT, workspace, "package.json"), "utf8"));
      assert.match(scripts.test, /pnpm run test:unit && pnpm run test:pty$/u, workspace);
    }
    assert.match(
      manifest.scripts["test:ci-unit"],
      /^pnpm run test:release && .*--filter=@synthryn\/sytui --filter=sytui-showcase run --if-present test:unit$/u,
    );
    assert.match(
      manifest.scripts["test:ci-pty"],
      /--filter=@synthryn\/sytui --filter=sytui-showcase run --if-present test:pty$/u,
    );
    run("", "pty");
    assert.deepEqual(calls(), [
      ["run", "build"],
      ["run", "test:prepared:pty"],
    ]);
    assert.equal(run("test:prepared:pty", "pty").status, 23);
    assert.notEqual(run("", "bogus").status, 0);
    run();
    const args = commands.at(-1);
    assert.deepEqual(args.slice(-3), ["run", "--if-present", "pack:check"]);
    const selected = args.slice(0, -3).map((arg) => arg.replace(/^--filter=/u, ""));
    // The Alpha pack list omits the Beta-deferred extension packages; only `@synthryn/sytui` is delegated.
    const packed = [...manifest.scripts.pack.matchAll(/--filter=(\S+)/gu)].map((m) => m[1]);
    assert.ok(packed.includes("@synthryn/sytui"));
    assert.deepEqual(
      selected.toSorted(byName),
      packed.filter((name) => name !== "@synthryn/sytui").toSorted(byName),
    );
    const failedSource = run("build");
    assert.equal(failedSource.status, 23, failedSource.stderr);
    assert.deepEqual(calls().at(-1), ["run", "build"]);
    const failedPack = run("pack:check");
    assert.equal(failedPack.status, 23, failedPack.stderr);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

void test("runtime authority script picks the pack check by tier", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-ci-authority-"));
  try {
    const output = join(fixture, "calls");
    for (const tool of ["pnpm", "stub-runtime"]) {
      writeFileSync(join(fixture, tool), `#!/bin/sh\necho "${tool} $*" >> "${output}"\n`, {
        mode: 0o755,
      });
    }
    const run = (tier) => {
      writeFileSync(output, "");
      const result = spawnSync(
        "bash",
        [join(ROOT, "scripts/ci/ci-runtime-authority.sh"), "stub-runtime", tier],
        {
          encoding: "utf8",
          env: { ...process.env, PATH: `${fixture}:${process.env.PATH}` },
        },
      );
      assert.equal(result.status, 0, result.stderr);
      return readFileSync(output, "utf8").trim().split("\n");
    };
    assert.deepEqual(run("master"), [
      "pnpm --dir packages/sytui run metadata:check",
      "stub-runtime packages/sytui/scripts/pack-check.mjs --aggregate-candidate",
    ]);
    assert.deepEqual(run("staging"), [
      "pnpm --dir packages/sytui run metadata:check",
      "stub-runtime packages/sytui/scripts/pack-check.mjs packages/sytui",
    ]);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
