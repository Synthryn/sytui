import assert from "node:assert/strict";
import test from "node:test";
import { runTrustedGit, trustedGitExecutable } from "./native-provenance-format.mjs";
import { missingPathError, windowsFixture } from "./native-provenance-test-support.mjs";

test("native provenance discovers the GitHub Windows Git installation without PATH lookup", () => {
  const fixture = windowsFixture("C:\\Program Files\\Git\\cmd\\git.exe");
  const executable = trustedGitExecutable({
    platform: "win32",
    environment: {
      PATH: "C:\\attacker\\bin",
      ProgramFiles: "D:\\Program Files",
      "ProgramFiles(x86)": "D:\\Program Files (x86)",
      SystemRoot: "D:\\Windows",
    },
    lstat: (path) => fixture.lstat(path),
    realpath: (path) => fixture.realpath(path),
  });
  assert.equal(executable, "C:\\Program Files\\Git\\cmd\\git.exe");
});

test("native provenance uses fixed x86 roots and ignores alternate-drive environment roots", () => {
  const fixture = windowsFixture("C:\\Program Files (x86)\\Git\\bin\\git.exe");
  const executable = trustedGitExecutable({
    platform: "win32",
    environment: {
      Path: "D:\\attacker\\bin",
      ProgramFiles: "C:\\attacker\\Program Files",
      "ProgramFiles(x86)": "D:/Program Files (x86)/",
      SystemRoot: "relative\\Windows",
    },
    lstat: (path) => fixture.lstat(path),
    realpath: (path) => fixture.realpath(path),
  });
  assert.equal(executable, "C:\\Program Files (x86)\\Git\\bin\\git.exe");
});

test("native provenance fails closed for PATH Git and an untrusted absolute SystemRoot", () => {
  const lstatPaths = [];
  assert.throws(
    () =>
      trustedGitExecutable({
        platform: "win32",
        environment: {
          PATH: "C:\\attacker\\bin",
          ProgramFiles: "C:\\attacker",
          "ProgramFiles(x86)": "relative",
          SystemRoot: "D:\\attacker",
        },
        lstat(path) {
          lstatPaths.push(path);
          throw missingPathError();
        },
        realpath() {
          throw missingPathError();
        },
      }),
    /native provenance trusted Git executable is missing/u,
  );
  assert.equal(
    lstatPaths.some((path) => path.includes("attacker")),
    false,
  );
  assert.equal(
    lstatPaths.some((path) => path.startsWith("D:\\")),
    false,
  );
});

test("native provenance rejects a symlinked Windows Git file", () => {
  const fixture = windowsFixture("C:\\Program Files\\Git\\cmd\\git.exe", {
    symlinkPath: "C:\\Program Files\\Git\\cmd\\git.exe",
  });
  assert.throws(
    () =>
      trustedGitExecutable({
        platform: "win32",
        lstat: (path) => fixture.lstat(path),
        realpath: (path) => fixture.realpath(path),
      }),
    /native provenance trusted Git executable is missing/u,
  );
  assert.equal(fixture.lstatPaths.includes("C:\\Program Files\\Git\\cmd\\git.exe"), true);
  assert.equal(fixture.realpathPaths.includes("C:\\Program Files\\Git\\cmd\\git.exe"), false);
});

test("native provenance rejects a reparse-point parent in a Windows Git path", () => {
  const fixture = windowsFixture("C:\\Program Files\\Git\\cmd\\git.exe", {
    reparsePath: "C:\\Program Files\\Git\\cmd",
    reparseTarget: "D:\\attacker\\Git\\cmd",
  });
  assert.throws(
    () =>
      trustedGitExecutable({
        platform: "win32",
        lstat: (path) => fixture.lstat(path),
        realpath: (path) => fixture.realpath(path),
      }),
    /native provenance trusted Git executable is missing/u,
  );
  assert.equal(fixture.realpathPaths.includes("C:\\Program Files\\Git\\cmd"), true);
  assert.equal(fixture.realpathPaths.includes("D:\\attacker\\Git\\cmd"), false);
});

test("native provenance strips mixed-case Git variables before trusted execution", () => {
  const calls = [];
  const fixture = windowsFixture("C:\\Program Files\\Git\\cmd\\git.exe");
  const output = runTrustedGit(["status"], "C:\\repo", {
    platform: "win32",
    lstat: (path) => fixture.lstat(path),
    realpath: (path) => fixture.realpath(path),
    environment: {
      Path: "C:\\safe",
      GIT_DIR: "C:\\attacker\\uppercase",
      git_dir: "C:\\attacker\\lowercase",
      Git_Work_Tree: "C:\\attacker\\worktree",
      git_config_count: "1",
      GIT_OBJECT_DIRECTORY: "C:\\attacker\\objects",
      retained: "yes",
    },
    execute(path, args, options) {
      calls.push({ args, options, path });
      return "ok";
    },
  });
  assert.equal(output, "ok");
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.path, "C:\\Program Files\\Git\\cmd\\git.exe");
  assert.deepEqual(call.args, ["--no-replace-objects", "status"]);
  assert.equal(call.options.cwd, "C:\\repo");
  assert.equal(call.options.env.retained, "yes");
  for (const name of [
    "GIT_DIR",
    "git_dir",
    "Git_Work_Tree",
    "git_config_count",
    "GIT_OBJECT_DIRECTORY",
  ]) {
    assert.equal(Object.hasOwn(call.options.env, name), false, name);
  }
  assert.equal(call.options.env.GIT_CONFIG_GLOBAL, "NUL");
  assert.equal(call.options.env.GIT_CONFIG_NOSYSTEM, "1");
});
