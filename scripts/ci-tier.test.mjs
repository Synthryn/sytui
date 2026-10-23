import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const ROOT = resolve(import.meta.dirname, "..");

for (const workflow of [".github/workflows/ci.yml", ".forgejo/workflows/ci.yml"]) {
  const source = readFileSync(join(ROOT, workflow), "utf8");
  void test(`${workflow}: concurrency separates retargeted pull requests`, () => {
    const group = source.match(/^  group: (.+)$/mu)?.[1];
    assert.ok(group);
    const identity = (workflowName, ref, base) =>
      group
        .replaceAll("${{ github.workflow }}", workflowName)
        .replaceAll("${{ github.ref }}", ref)
        .replaceAll("${{ github.base_ref }}", base);
    const prRef = "refs/pull/7/merge";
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

  const tierJob = source.match(/^  tier:\n([\s\S]*?)(?=^  dev-feedback:)/mu)?.[1];
  assert.ok(tierJob, `${workflow} must select a tier before feedback`);
  const shell = tierJob
    .match(/        run: \|\n((?:          .*\n|\n)+)/u)?.[1]
    ?.split("\n")
    .map((line) => line.slice(10))
    .join("\n");
  assert.ok(shell, `${workflow} must route using an inline shell step`);

  void test(`${workflow}: actual routing ignores candidate code and PR head`, () => {
    const fixture = mkdtempSync(join(tmpdir(), "sytui-ci-routing-"));
    try {
      mkdirSync(join(fixture, "scripts"));
      writeFileSync(
        join(fixture, "scripts/ci-tier.mjs"),
        'import { appendFileSync } from "node:fs"; appendFileSync(process.env.GITHUB_OUTPUT, "tier=dev\\n");',
      );
      const output = join(fixture, "output");
      const run = (context) => {
        writeFileSync(output, "");
        const result = spawnSync("/bin/bash", ["--noprofile", "--norc", "-c", shell], {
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
          assert.equal(result.output, `tier=${tier}\n`);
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
      assert.doesNotMatch(
        tierJob,
        /uses:|node scripts\//u,
        "routing must not check out or execute candidate source",
      );
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
}

void test("Forgejo admits sanitizer memory and confines namespace capability to conformance", () => {
  const source = readFileSync(join(ROOT, ".forgejo/workflows/ci.yml"), "utf8");
  const jobs = [...source.matchAll(/^  ([\w-]+):\n([\s\S]*?)(?=^  [\w-]+:|(?![\s\S]))/gmu)].filter(
    (match) => match[2].includes("    container:"),
  );
  assert.ok(jobs.length > 0);
  for (const [, name, job] of jobs) {
    const options = job.match(/^      options: (.+)$/mu)?.[1].split(/\s+/u);
    assert.ok(options, `${name} must declare container limits`);
    if (name === "rust-sanitizer") {
      assert.ok(options.includes("--memory=2176m"));
      assert.ok(options.includes("--memory-swap=2176m"));
    }
    assert.ok(options.includes("--cpus=3"));
    assert.ok(options.includes("--pids-limit=256"));
    assert.ok(!options.includes("--privileged"));
    assert.ok(!options.some((option) => option.startsWith("--security-opt")));
    assert.deepEqual(
      options.filter((option) => option.startsWith("--cap-")),
      name === "cross-language-conformance" ? ["--cap-add=SYS_ADMIN"] : [],
    );
  }
  assert.ok(jobs.some(([, name]) => name === "rust-sanitizer"));
  assert.ok(jobs.some(([, name]) => name === "cross-language-conformance"));
});
