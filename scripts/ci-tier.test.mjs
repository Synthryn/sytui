import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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

void test("Forgejo confines namespace and cgroup admissions to isolation consumers", () => {
  const source = readFileSync(join(ROOT, ".forgejo/workflows/ci.yml"), "utf8");
  const jobs = [...source.matchAll(/^  ([\w-]+):\n([\s\S]*?)(?=^  [\w-]+:|(?![\s\S]))/gmu)].filter(
    (match) => match[2].includes("    container:"),
  );
  assert.ok(jobs.length > 0);
  for (const [, name, job] of jobs) {
    const options = job.match(/^      options: (.+)$/mu)?.[1].split(/\s+/u);
    assert.ok(options, `${name} must declare container limits`);
    const memory =
      name === "check"
        ? "4096m"
        : name === "rust-sanitizer" || name === "private-release"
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
    const conformance = name === "cross-language-conformance";
    const runtime = name === "cross-platform-runtime";
    assert.deepEqual(
      options.filter((option) => option.startsWith("--security-opt")),
      [],
    );
    assert.match(
      job,
      conformance || runtime ? /runs-on: homelab-isolation\n/u : /runs-on: homelab\n/u,
    );
    assert.deepEqual(
      options.filter((option) => option.startsWith("--user=")),
      conformance || runtime ? ["--user=0"] : [],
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
    if (conformance) {
      assert.match(job, /chown -R sytui:sytui "\$GITHUB_WORKSPACE" \/home\/sytui\/\.cargo/u);
      for (const command of ["npm run build", "node scripts/cargo-dev.mjs build"]) {
        assert.ok(
          job.includes(
            `setpriv --reuid=sytui --regid=sytui --init-groups --no-new-privs ${command}`,
          ),
          `conformance must build as the image toolchain owner: ${command}`,
        );
      }
      assert.match(job, /run: node scripts\/cross-language-conformance\.mjs --strict/u);
    }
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
      assert.match(job, /python3 scripts\/ci-cgroup-delegation\.py bash -euc/u);
      assert.match(
        job,
        /\$\{\{ matrix.runtime \}\} packages\/sytui\/scripts\/pack-check\.mjs packages\/sytui/u,
      );
      assert.match(
        job,
        /if \[\[ "\$\{\{ needs.tier.outputs.tier \}\}" == master \]\]; then\n +\$\{\{ matrix.runtime \}\} packages\/sytui\/scripts\/pack-check\.mjs --aggregate-candidate/u,
      );
      assert.match(
        job,
        /npm --prefix packages\/sytui-extension-host run pack:check:\$\{\{ matrix.runtime \}\}/u,
      );
      assert.equal((job.match(/pack:check:\$\{\{ matrix.runtime \}\}/gu) ?? []).length, 1);
      const delegation = job.split("      - name: Run packed isolation consumer contracts\n")[1];
      assert.ok(delegation);
      const shell = delegation
        .replace(/^        run: \|\n/u, "")
        .replace(/^          /gmu, "")
        .replaceAll("${{ matrix.runtime }}", "node");
      const syntax = spawnSync("bash", ["-n"], { input: shell, encoding: "utf8" });
      assert.equal(syntax.status, 0, syntax.stderr);
    }
    if (name === "native-artifact-aggregate") {
      assert.doesNotMatch(job, /pack:aggregate-candidate/u);
    }
  }
  assert.ok(jobs.some(([, name]) => name === "rust-sanitizer"));
  assert.ok(jobs.some(([, name]) => name === "cross-language-conformance"));
  assert.ok(jobs.some(([, name]) => name === "cross-platform-runtime"));
});

void test("delegation drains PID races and restores in controller/process/mount order", () => {
  const result = spawnSync("python3", [join(ROOT, "scripts/ci-cgroup-delegation.test.py")], {
    encoding: "utf8",
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Ran 4 tests/u);
});

void test("Forgejo partitions every packed workspace without changing the local gate", () => {
  const source = readFileSync(join(ROOT, ".forgejo/workflows/ci.yml"), "utf8");
  const check = source.match(/^  check:\n([\s\S]*?)(?=^  docs:)/mu)?.[1];
  assert.ok(check);
  assert.match(check, /runs-on: homelab\n/u);
  assert.match(check, /node scripts\/ci-check-unprivileged\.mjs/u);
  const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.ok(manifest.scripts.check.endsWith(" && npm run pack"));
  assert.equal(manifest.scripts.pack, "npm run pack:check --workspaces --if-present");

  const fixture = mkdtempSync(join(tmpdir(), "sytui-ci-pack-"));
  try {
    const output = join(fixture, "arguments.json");
    writeFileSync(
      join(fixture, "npm"),
      `#!${process.execPath}\nimport { appendFileSync } from "node:fs";\nconst args = process.argv.slice(2);\nappendFileSync(${JSON.stringify(output)}, JSON.stringify(args) + "\\n");\nif (args[1] === process.env.SYTUI_TEST_FAIL_COMMAND) process.exit(23);\n`,
      { mode: 0o755 },
    );
    const run = (failCommand = "") => {
      writeFileSync(output, "");
      return spawnSync(process.execPath, [join(ROOT, "scripts/ci-check-unprivileged.mjs")], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${fixture}:${process.env.PATH}`,
          SYTUI_TEST_FAIL_COMMAND: failCommand,
        },
      });
    };
    const calls = () =>
      readFileSync(output, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const commands = calls();
    assert.deepEqual(
      commands.slice(0, -1),
      manifest.scripts.check
        .split(" && ")
        .slice(0, -1)
        .map((command) => command.split(" ").slice(1)),
    );
    const args = commands.at(-1);
    assert.deepEqual(args.slice(0, 3), ["run", "pack:check", "--if-present"]);
    const selected = args.slice(3).map((arg) => arg.replace(/^--workspace=/u, ""));
    const all = globSync(
      manifest.workspaces.map((workspace) => `${workspace}/package.json`),
      { cwd: ROOT },
    ).map(dirname);
    const delegated = ["packages/sytui", "packages/sytui-extension-host"];
    assert.deepEqual(
      selected.toSorted(),
      all.filter((path) => !delegated.includes(path)).toSorted(),
    );
    assert.equal(new Set([...selected, ...delegated]).size, all.length);
    const failedSource = run("build");
    assert.equal(failedSource.status, 23, failedSource.stderr);
    assert.deepEqual(calls().at(-1), ["run", "build"]);
    const failedPack = run("pack:check");
    assert.equal(failedPack.status, 23, failedPack.stderr);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
