import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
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
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { parseArguments, releaseHelp, runReleaseCheck } from "./release-check.mjs";
import { assertCleanReleaseSource } from "./release-check-git.mjs";
import { runFixtureGit, writeMinimalReleaseFixture } from "./release-check-fixture.mjs";
import { ROOT } from "./release-check-test-support.mjs";

void test("parses only the documented command modes", () => {
  assert.deepEqual(parseArguments([]), { help: false, publishDryRun: false });
  assert.deepEqual(parseArguments(["--publish-dry-run"]), {
    help: false,
    publishDryRun: true,
  });
  assert.deepEqual(parseArguments(["--help"]), {
    help: true,
    publishDryRun: false,
  });
  assert.deepEqual(parseArguments(["--publish-dry-run", "--help"]), {
    help: true,
    publishDryRun: true,
  });
  assert.throws(() => parseArguments(["--network"]), /unknown release option/u);
  assert.match(releaseHelp(), /never publishes and forces npm registry requests offline/u);
});

void test("requires a clean source worktree and permits only declared generated output", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    let candidate = assertCleanReleaseSource(fixture);
    assert.match(candidate.revision, /^[0-9a-f]{40}$/u);
    assert.match(candidate.tree, /^[0-9a-f]{40}$/u);

    const generatedOutput = join(fixture, "packages/sytui/dist/generated.js");
    mkdirSync(join(generatedOutput, ".."), { recursive: true });
    writeFileSync(generatedOutput, "generated\n");
    assert.doesNotThrow(() => assertCleanReleaseSource(fixture, candidate));

    // A local build stages the native package beside its tracked manifest.
    const nativePackage = join(fixture, "native/darwin-arm64");
    mkdirSync(join(nativePackage, "dist"), { recursive: true });
    writeFileSync(
      join(nativePackage, ".gitignore"),
      "native-artifacts.json\nLICENSE\nTHIRD-PARTY-NOTICES\n",
    );
    runFixtureGit(fixture, ["add", "native/darwin-arm64/.gitignore"]);
    runFixtureGit(fixture, [
      "-c",
      "user.name=SyTUI release fixture",
      "-c",
      "user.email=release-fixture@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "native package",
    ]);
    candidate = assertCleanReleaseSource(fixture);
    for (const file of [
      "dist/sytui-napi.node",
      "native-artifacts.json",
      "LICENSE",
      "THIRD-PARTY-NOTICES",
    ]) {
      writeFileSync(join(nativePackage, file), "generated\n");
    }
    assert.doesNotThrow(() => assertCleanReleaseSource(fixture, candidate));

    for (const file of ["AGENTS.md", "PLAN.md"]) {
      writeFileSync(join(fixture, file), `private ${file}\n`);
      assert.doesNotThrow(() => assertCleanReleaseSource(fixture, candidate));
    }

    const packagePath = join(fixture, "package.json");
    const packageBytes = readFileSync(packagePath);
    writeFileSync(packagePath, Buffer.concat([packageBytes, Buffer.from("\n")]));
    let childCalls = 0;
    assert.throws(
      () =>
        runReleaseCheck({
          root: fixture,
          execute() {
            childCalls += 1;
          },
        }),
      /release source\/worktree is dirty or untracked/u,
    );
    assert.equal(childCalls, 0);
    writeFileSync(packagePath, packageBytes);

    const ignoredNonOutput = join(fixture, "unexpected.log");
    writeFileSync(ignoredNonOutput, "not generated release output\n");
    assert.throws(
      () => assertCleanReleaseSource(fixture, candidate),
      /release source\/worktree is dirty or untracked/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("compares tracked generated files with HEAD despite index visibility flags", () => {
  const fixture = writeMinimalReleaseFixture();
  const trackedPath = "packages/sytui/dist/tracked.js";
  const trackedFile = join(fixture, trackedPath);
  try {
    mkdirSync(join(trackedFile, ".."), { recursive: true });
    writeFileSync(trackedFile, "committed\n");
    runFixtureGit(fixture, ["add", "--force", trackedPath]);
    runFixtureGit(fixture, [
      "-c",
      "user.name=SyTUI release fixture",
      "-c",
      "user.email=release-fixture@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "tracked generated output",
    ]);
    const candidate = assertCleanReleaseSource(fixture);

    writeFileSync(trackedFile, "modified\n");
    assert.throws(
      () => assertCleanReleaseSource(fixture, candidate),
      /release source\/worktree is dirty or untracked/u,
    );

    for (const [flag, marker] of [
      ["--assume-unchanged", "h"],
      ["--skip-worktree", "S"],
    ]) {
      runFixtureGit(fixture, [
        "update-index",
        "--no-assume-unchanged",
        "--no-skip-worktree",
        trackedPath,
      ]);
      runFixtureGit(fixture, ["update-index", flag, trackedPath]);
      assert.equal(
        runFixtureGit(fixture, ["ls-files", "-v", "--", trackedPath]).slice(0, 1),
        marker,
      );
      assert.throws(
        () => assertCleanReleaseSource(fixture, candidate),
        /release source\/worktree is dirty or untracked/u,
      );
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("binds source identity to the unreplaced HEAD revision and tree", () => {
  const fixture = writeMinimalReleaseFixture();
  const replacementIndex = join(fixture, ".git", "replacement-index");
  const replacementMarker = join(fixture, "replacement-marker.txt");
  const defaultEnvironment = { ...process.env };
  delete defaultEnvironment.GIT_NO_REPLACE_OBJECTS;
  try {
    const originalRevision = runFixtureGit(
      fixture,
      ["--no-replace-objects", "rev-parse", "HEAD"],
      defaultEnvironment,
    ).trim();
    const originalTree = runFixtureGit(
      fixture,
      ["--no-replace-objects", "rev-parse", "HEAD^{tree}"],
      defaultEnvironment,
    ).trim();
    writeFileSync(replacementMarker, "replacement tree\n");
    const replacementEnvironment = {
      ...defaultEnvironment,
      GIT_INDEX_FILE: replacementIndex,
    };
    runFixtureGit(fixture, ["read-tree", "HEAD"], replacementEnvironment);
    runFixtureGit(fixture, ["add", "--", "replacement-marker.txt"], replacementEnvironment);
    const replacementTree = runFixtureGit(fixture, ["write-tree"], replacementEnvironment).trim();
    const replacementRevision = runFixtureGit(
      fixture,
      [
        "-c",
        "user.name=SyTUI release fixture",
        "-c",
        "user.email=release-fixture@example.invalid",
        "commit-tree",
        replacementTree,
        "-p",
        originalRevision,
      ],
      {
        ...replacementEnvironment,
        GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
        GIT_AUTHOR_EMAIL: "release-fixture@example.invalid",
        GIT_AUTHOR_NAME: "SyTUI release fixture",
        GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
        GIT_COMMITTER_EMAIL: "release-fixture@example.invalid",
        GIT_COMMITTER_NAME: "SyTUI release fixture",
      },
    ).trim();
    runFixtureGit(fixture, ["replace", originalRevision, replacementRevision], defaultEnvironment);
    rmSync(replacementMarker);
    rmSync(replacementIndex, { force: true });

    const replacedTree = runFixtureGit(
      fixture,
      ["rev-parse", "HEAD^{tree}"],
      defaultEnvironment,
    ).trim();
    assert.notEqual(replacedTree, originalTree);
    assert.equal(replacedTree, replacementTree);

    assert.deepEqual(assertCleanReleaseSource(fixture), {
      revision: originalRevision,
      tree: originalTree,
    });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects repository-local Git credentials before child gates", () => {
  const fixture = writeMinimalReleaseFixture();
  const configPath = join(fixture, ".git/config");
  const cleanConfig = readFileSync(configPath, "utf8");
  try {
    for (const unsafeConfig of [
      "[credential]\n\thelper = store\n",
      "[http]\n\textraheader = Authorization: Bearer fixture-secret\n",
      '[http "https://github.invalid"]\n\textraheader = Authorization: Bearer fixture-secret\n',
    ]) {
      writeFileSync(configPath, `${cleanConfig}\n${unsafeConfig}`);
      let childCalls = 0;
      assert.throws(
        () =>
          runReleaseCheck({
            root: fixture,
            execute() {
              childCalls += 1;
            },
          }),
        /repository Git configuration contains credential helpers or authorization extraheaders/u,
      );
      assert.equal(childCalls, 0);
      writeFileSync(configPath, cleanConfig);
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects included and worktree Git credentials before child gates", () => {
  const fixture = writeMinimalReleaseFixture();
  const configPath = join(fixture, ".git/config");
  const includePath = join(fixture, ".git/release-unsafe.config");
  const worktreePath = join(fixture, ".git/config.worktree");
  const cleanConfig = readFileSync(configPath, "utf8");
  try {
    writeFileSync(
      includePath,
      '[http "https://github.invalid"]\n\textraheader = Authorization: Bearer included\n',
    );
    writeFileSync(configPath, `${cleanConfig}\n[include]\n\tpath = release-unsafe.config\n`);
    let childCalls = 0;
    assert.throws(
      () =>
        runReleaseCheck({
          root: fixture,
          execute() {
            childCalls += 1;
          },
        }),
      /repository Git configuration contains credential helpers or authorization extraheaders/u,
    );
    assert.equal(childCalls, 0);

    writeFileSync(configPath, `${cleanConfig}\n[extensions]\n\tworktreeConfig = true\n`);
    writeFileSync(worktreePath, '[credential "https://github.invalid"]\n\thelper = store\n');
    childCalls = 0;
    assert.throws(
      () =>
        runReleaseCheck({
          root: fixture,
          execute() {
            childCalls += 1;
          },
        }),
      /repository Git configuration contains credential helpers or authorization extraheaders/u,
    );
    assert.equal(childCalls, 0);
  } finally {
    rmSync(fixture, {
      force: true,
      recursive: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
});

void test(
  "does not let a PATH Git executable forge source identity",
  { skip: process.platform === "win32" },
  () => {
    const fixture = writeMinimalReleaseFixture();
    const fakeBin = mkdtempSync(join(tmpdir(), "sytui-fake-git-"));
    const marker = join(fakeBin, "invoked");
    try {
      const fakeGit = join(fakeBin, "git");
      writeFileSync(
        fakeGit,
        `#!/bin/sh\nprintf 'invoked\\n' > ${JSON.stringify(marker)}\nprintf 'git version 99.99.99\\n'\n`,
      );
      chmodSync(fakeGit, 0o755);
      const moduleUrl = pathToFileURL(join(ROOT, "scripts/release/release-check-git.mjs")).href;
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { assertCleanReleaseSource } from ${JSON.stringify(moduleUrl)}; assertCleanReleaseSource(${JSON.stringify(fixture)});`,
        ],
        {
          cwd: ROOT,
          env: { ...process.env, PATH: fakeBin },
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(existsSync(marker), false);
    } finally {
      rmSync(fixture, { force: true, recursive: true });
      rmSync(fakeBin, { force: true, recursive: true });
    }
  },
);
