import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, it } from "vitest";

const PACKAGE_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const CLEANUP_SCRIPT_PATH = fileURLToPath(
  new URL("./private-runtime-test-cleanup.py", import.meta.url),
);
const VITEST_CLI_PATH = join(
  fileURLToPath(new URL(".", import.meta.resolve("vitest/package.json"))),
  "vitest.mjs",
);
const SETUP_TEST_REPORT = "SYTUI_EXTENSION_HOST_SETUP_REPORT";
const PROCESS_SUITE_FIXTURE = `
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { afterAll, it } from "vitest";

const root = process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT;
const report = process.env.${SETUP_TEST_REPORT};
assert.ok(root !== undefined);
assert.ok(report !== undefined);

it("reports its process-owned setup root", () => {
  writeFileSync(report, JSON.stringify({ pid: process.pid, root }));
});

afterAll(() => {
  setImmediate(() => {
    writeFileSync(
      report,
      JSON.stringify({
        pid: process.pid,
        root,
        environmentRoot: process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT,
        rootExists: existsSync(root),
      }),
    );
  });
});
`;

interface SetupReport {
  readonly pid: number;
  readonly root: string;
  readonly environmentRoot: string | undefined;
  readonly rootExists: boolean;
}

function setupReport(path: string): SetupReport {
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (
    typeof value !== "object" ||
    value === null ||
    !("pid" in value) ||
    typeof value.pid !== "number" ||
    !Number.isSafeInteger(value.pid) ||
    !("root" in value) ||
    typeof value.root !== "string" ||
    !("environmentRoot" in value) ||
    typeof value.environmentRoot !== "string" ||
    !("rootExists" in value) ||
    typeof value.rootExists !== "boolean"
  ) {
    throw new Error("private runtime setup process report is invalid");
  }
  return {
    pid: value.pid,
    root: value.root,
    environmentRoot: value.environmentRoot,
    rootExists: value.rootExists,
  };
}

const RACE_TEST_SOURCE = `
import importlib.util
import os
import stat
import sys
import tempfile

spec = importlib.util.spec_from_file_location("cleanup", sys.argv[1])
cleanup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cleanup)
flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
with tempfile.TemporaryDirectory(prefix="sytui-cleanup-race-") as parent:
    root = os.path.join(parent, "owned")
    outside = os.path.join(parent, "outside")
    os.mkdir(root)
    os.mkdir(os.path.join(root, "nested"))
    restricted = os.path.join(root, "restricted")
    os.mkdir(restricted)
    with open(os.path.join(restricted, "entry"), "w", encoding="utf8") as stream:
        stream.write("owned")
    os.chmod(restricted, 0o500)
    os.mkdir(outside)
    sentinel = os.path.join(outside, "sentinel")
    with open(sentinel, "w", encoding="utf8") as stream:
        stream.write("preserve")
    parent_fd = os.open(parent, flags)
    root_fd = os.open("owned", flags, dir_fd=parent_fd)
    identity = os.fstat(root_fd)
    original_open = os.open
    replaced = False
    def swap_before_open(path, flags, mode=0o777, *, dir_fd=None):
        global replaced
        if not replaced and path == "nested" and dir_fd == root_fd:
            os.rename("nested", "parked", src_dir_fd=root_fd, dst_dir_fd=root_fd)
            os.symlink(outside, "nested", target_is_directory=True, dir_fd=root_fd)
            replaced = True
        return original_open(path, flags, mode, dir_fd=dir_fd)
    os.open = swap_before_open
    try:
        try:
            cleanup.remove_owned_root(parent_fd, root_fd, "owned", identity.st_dev, identity.st_ino)
        except OSError:
            assert replaced
        else:
            raise AssertionError("directory-to-symlink swap was not rejected")
        assert os.path.islink(os.path.join(root, "nested"))
        with open(sentinel, encoding="utf8") as stream:
            assert stream.read() == "preserve"
        os.unlink("nested", dir_fd=root_fd)
        os.rename("parked", "nested", src_dir_fd=root_fd, dst_dir_fd=root_fd)
    finally:
        os.open = original_open
        cleanup.remove_owned_root(parent_fd, root_fd, "owned", identity.st_dev, identity.st_ino)
        os.close(root_fd)
        os.close(parent_fd)
    assert not os.path.exists(root)
    with open(sentinel, encoding="utf8") as stream:
        assert stream.read() == "preserve"
`;

describe("private runtime test setup", () => {
  afterAll(() => {
    const root = process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT;
    assert.ok(root !== undefined, "private runtime setup root is missing");
    assert.ok(existsSync(root), "setup root was removed before suite teardown");
  });

  it("tears down its real Vitest process root without escaping a swapped directory", () => {
    const ambientRoot = mkdtempSync(join(tmpdir(), "sytui-ambient-runtime-sentinel-"));
    const sentinel = join(ambientRoot, "sentinel");
    writeFileSync(sentinel, "preserve");
    const runnerRoot = mkdtempSync(join(tmpdir(), "sytui-setup-runner-"));
    const fixtureDirectory = join(runnerRoot, "test");
    mkdirSync(fixtureDirectory);
    writeFileSync(
      join(fixtureDirectory, "private-runtime-setup.fixture.test.ts"),
      PROCESS_SUITE_FIXTURE,
    );
    const reportPath = join(runnerRoot, "result.json");
    try {
      const vitest = spawnSync(
        process.execPath,
        [
          VITEST_CLI_PATH,
          "run",
          "--config",
          join(PACKAGE_ROOT, "vitest.config.ts"),
          "--root",
          runnerRoot,
        ],
        {
          cwd: PACKAGE_ROOT,
          encoding: "utf8",
          env: {
            ...process.env,
            NODE_ENV: "test",
            SYTUI_TEST_PRIVATE_RUNTIME_ROOT: ambientRoot,
            [SETUP_TEST_REPORT]: reportPath,
            TMPDIR: tmpdir(),
            NODE_OPTIONS: "",
          },
          timeout: 60_000,
        },
      );
      assert.equal(vitest.error, undefined);
      assert.equal(vitest.status, 0, `Vitest child failed:\n${vitest.stdout}\n${vitest.stderr}`);
      const report = setupReport(reportPath);
      assert.notEqual(report.root, ambientRoot);
      assert.equal(existsSync(report.root), false);
      assert.equal(report.environmentRoot, "");
      assert.equal(report.rootExists, false);
      assert.equal(existsSync(sentinel), true);
      assert.throws(() => process.kill(report.pid, 0), { code: "ESRCH" });

      const race = spawnSync("python3", ["-c", RACE_TEST_SOURCE, CLEANUP_SCRIPT_PATH], {
        encoding: "utf8",
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
        timeout: 30_000,
      });
      assert.equal(race.error, undefined);
      assert.equal(race.status, 0, `symlink swap cleanup test failed:\n${race.stderr}`);
    } finally {
      rmSync(ambientRoot, { recursive: true, force: true });
      rmSync(runnerRoot, { recursive: true, force: true });
    }
  }, 95_000);
});
