import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { runTrustedGit } from "../packages/sytui/scripts/native-provenance-format.mjs";

const ROOT = resolve(import.meta.dirname, "..");

void test("local wrapper admits the dev check without promoting or releasing", () => {
  const localCi = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts["ci:local"];
  const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const condition = workflow.match(/^  check:\n    if: (.+)$/mu)?.[1];
  assert.ok(condition);
  const fixture = mkdtempSync(join(tmpdir(), "sytui-local-admission-"));
  const bin = join(fixture, "bin");
  mkdirSync(bin);
  mkdirSync(join(fixture, "scripts"));
  writeFileSync(join(fixture, "scripts/local-ci-runner.Dockerfile"), "");
  const store = join(fixture, "store");
  mkdirSync(store);
  const eventPath = join(fixture, "event.json");
  const argumentsPath = join(fixture, "arguments");
  const executables = {
    docker:
      '#!/bin/sh\ncase "$1 $2" in\n"volume create") echo volume;;\n"create --volume") echo stage;;\nesac\n',
    node: '#!/bin/sh\nprintf "%s\\n" "$SYTUI_TEST_STORE"\n',
    act: '#!/bin/sh\nprintf "%s\\n" "$@" > "$SYTUI_TEST_ARGUMENTS"\nwhile [ "$#" -gt 0 ]; do\nif [ "$1" = -e ]; then shift; cat "$1" > "$SYTUI_TEST_EVENT"; fi\nshift\ndone\nexit 7\n',
  };
  for (const [name, source] of Object.entries(executables)) {
    writeFileSync(join(bin, name), source, { mode: 0o755 });
  }
  try {
    const result = spawnSync("sh", ["-c", localCi], {
      cwd: fixture,
      encoding: "utf8",
      timeout: 3000,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        SYTUI_TEST_STORE: store,
        SYTUI_TEST_EVENT: eventPath,
        SYTUI_TEST_ARGUMENTS: argumentsPath,
      },
    });
    assert.equal(result.status, 7, result.stderr);
    assert.equal(existsSync(store), false, "failed local checks still clean their Git store");
    assert.ok(existsSync(eventPath), "the wrapper must supply explicit local admission");
    const event = JSON.parse(readFileSync(eventPath, "utf8"));
    assert.equal(event.ref, undefined, "local admission must not impersonate another branch");
    const args = readFileSync(argumentsPath, "utf8").trim().split("\n");
    assert.equal(args[0], "push");
    assert.equal(args[args.indexOf("-j") + 1], "check");
    for (const tier of ["dev", "staging", "master"]) {
      for (const eventName of ["push", "pull_request", "workflow_dispatch"]) {
        for (const payload of [{}, event]) {
          assert.equal(
            runInNewContext(condition, {
              github: { event_name: eventName, event: payload },
              needs: { tier: { outputs: { tier } } },
            }),
            tier !== "dev" || (eventName === "push" && payload === event),
            `${tier}/${eventName}/local=${payload === event}`,
          );
        }
      }
    }
    const release = workflow.match(
      /^  private-release:\n[\s\S]*?    if: >-\n((?:      .+\n)+)/mu,
    )?.[1];
    assert.ok(release);
    for (const tier of ["dev", "staging", "master"]) {
      assert.equal(
        runInNewContext(release, {
          github: {
            event_name: "push",
            ref: `refs/heads/${tier}`,
            event: { ...event, repository: { fork: false, default_branch: "master" } },
          },
          needs: { tier: { outputs: { tier } } },
          format: (template, value) => template.replace("{0}", value),
        }),
        false,
        "local full checks must not admit private release",
      );
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

void test("pins local Act to the native ARM64 runner", () => {
  const actrc = readFileSync(join(ROOT, ".actrc"), "utf8");
  const dockerfile = readFileSync(join(ROOT, "scripts/local-ci-runner.Dockerfile"), "utf8");

  assert.match(actrc, /--container-architecture linux\/arm64/u);
  assert.doesNotMatch(actrc, /linux\/amd64/u);
  assert.match(
    dockerfile,
    /^FROM --platform=linux\/arm64 ghcr\.io\/catthehacker\/ubuntu:act-24\.04@sha256:/mu,
  );
});

void test("keeps Act job temporary roots container-local", () => {
  const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const checkJob = workflow.match(/\n  check:\n([\s\S]*?)(?=\n  docs:\n)/u)?.[1];
  assert.ok(checkJob);
  assert.match(checkJob, /TMP: \/tmp/u);
  assert.match(checkJob, /TEMP: \/tmp/u);
  assert.match(checkJob, /TMPDIR: \/tmp/u);
  assert.match(
    checkJob,
    /name: Verify local job temporary roots[\s\S]*?test "\$RUNNER_TEMP" = \/tmp[\s\S]*?test "\$TMP" = \/tmp[\s\S]*?test "\$TEMP" = \/tmp[\s\S]*?test "\$TMPDIR" = \/tmp/u,
  );

  const contributing = readFileSync(join(ROOT, "CONTRIBUTING.md"), "utf8");
  assert.match(
    contributing,
    /Act's[\s\S]*?`--rm` removes job containers and volumes after workflow failure/u,
  );
  assert.match(contributing, /only[\s\S]*?isolated Git store[\s\S]*?invocation/u);
  assert.match(contributing, /paths marked `Preserved`/u);
  assert.match(contributing, /same-UID host[\s\S]*?fail-closed/u);
});

void test("cleans local Act staging on workflow failure", () => {
  const packageJson = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const localCi = packageJson.scripts?.["ci:local"];
  const actrc = readFileSync(join(ROOT, ".actrc"), "utf8");
  const cleanupTrap = localCi.match(/trap '([^']+)' EXIT/u)?.[1];

  assert.ok(cleanupTrap);
  assert.match(localCi, /node scripts\/local-ci-git-store\.mjs/u);
  assert.match(localCi, /docker cp "\$git_store\/\."/u);
  assert.match(localCi, /act push[\s\S]*--rm/u);
  assert.match(cleanupTrap, /docker rm -f "\$stage"/u);
  assert.match(cleanupTrap, /docker volume rm "\$git_volume"/u);
  assert.match(cleanupTrap, /rm -rf -- "\$git_store"/u);
  assert.doesNotMatch(cleanupTrap, /docker (?:rm|volume rm)[^;]*\|\| true/u);
  assert.doesNotMatch(localCi, /rm -rf -- \/(?:private\/)?tmp/u);
  assert.doesNotMatch(actrc, /--bind|--volume/u);
  const syntax = spawnSync("sh", ["-n", "-c", localCi], { encoding: "utf8" });
  assert.equal(syntax.status, 0, syntax.stderr);

  const fixture = mkdtempSync(join(tmpdir(), "sytui-local-act-cleanup-"));
  const bin = join(fixture, "bin");
  const docker = join(bin, "docker");
  mkdirSync(bin);
  writeFileSync(
    docker,
    '#!/bin/sh\nprintf "%s\\n" "$*" >> "$SYTUI_TEST_DOCKER_LOG"\n' +
      '[ "$SYTUI_TEST_DOCKER_FAILURE" != volume ] || [ "$1 $2" != "volume rm" ] || exit 29\n',
  );
  chmodSync(docker, 0o755);

  try {
    for (const scenario of [
      { jobStatus: 7, dockerFailure: "", expectedStatus: 7 },
      { jobStatus: 0, dockerFailure: "volume", expectedStatus: 29 },
    ]) {
      const store = join(fixture, `git-store-${scenario.expectedStatus}`);
      const dockerLog = join(fixture, `docker-${scenario.expectedStatus}.log`);
      mkdirSync(store);
      writeFileSync(join(store, "object"), "temporary");
      const script = `stage=staging; git_volume=volume; git_store=${JSON.stringify(store)}; trap '${cleanupTrap}' EXIT; exit ${scenario.jobStatus}`;
      const result = spawnSync("sh", ["-c", script], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          SYTUI_TEST_DOCKER_FAILURE: scenario.dockerFailure,
          SYTUI_TEST_DOCKER_LOG: dockerLog,
        },
      });

      assert.equal(result.status, scenario.expectedStatus, result.stderr);
      assert.deepEqual(readFileSync(dockerLog, "utf8").trim().split("\n"), [
        "rm -f staging",
        "volume rm volume",
      ]);
      assert.equal(existsSync(store), false);
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("inspects a hosted Act checkout without trusting a local Git store", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-hosted-act-"));
  const environment = {
    PATH: process.env.PATH,
    ACT: "true",
    FORGEJO_ACTIONS: "true",
    GITHUB_WORKSPACE: fixture,
    GIT_DIR: "/untrusted-git",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "safe.directory",
    GIT_CONFIG_VALUE_0: "*",
  };
  try {
    const initialized = spawnSync("git", ["init", "--quiet", fixture], {
      encoding: "utf8",
    });
    assert.equal(initialized.status, 0, initialized.stderr);
    assert.equal(runTrustedGit(["status", "--porcelain=v1"], fixture, { environment }), "");
    writeFileSync(join(fixture, "untracked"), "native input");
    assert.equal(
      runTrustedGit(["status", "--porcelain=v1"], fixture, { environment }),
      "?? untracked\n",
    );
    assert.throws(
      () =>
        runTrustedGit(["status"], fixture, {
          environment: { ...environment, SYTUI_GIT_DIR: "/attacker-git" },
        }),
      /ACT requires SYTUI_GIT_DIR=\/sytui-act-git/u,
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
