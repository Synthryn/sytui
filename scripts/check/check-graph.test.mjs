import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildCheckGraph,
  LOCK_PERMITS,
  PTY_LANES,
  selectTasks,
  skipTasks,
  splitChain,
} from "./check-graph.mjs";
import { criticalPaths } from "./check-scheduler.mjs";

const ROOT = join(import.meta.dirname, "../..");

function writeManifest(root, rel, manifest) {
  mkdirSync(join(root, rel), { recursive: true });
  writeFileSync(join(root, rel, "package.json"), JSON.stringify(manifest));
}

function fixture(overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), "sytui-check-graph-"));
  writeFileSync(join(root, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n  - showcase\n");
  writeManifest(root, ".", {
    scripts: {
      "check:serial":
        "pnpm run static && pnpm run build && pnpm run typecheck && pnpm run test:prepared && pnpm run check:docs && pnpm run pack",
      static: "node scripts/static.mjs --check && node --test scripts/static.test.mjs",
      typecheck: "tsc -p tsconfig.json --noEmit",
      build: "node scripts/build/build-packages.mjs",
      "build:typescript": "node scripts/build/build-typescript-packages.mjs",
      "test:prepared": "node scripts/check/run-prepared-package-tests.mjs --root",
      test: "pnpm run test:release && pnpm -r run --if-present test",
      "test:release": "node --test scripts/a.test.mjs scripts/b.test.mjs",
      "check:docs": "node scripts/check/docs-examples.mjs",
      pack: "pnpm -r run --if-present pack:check",
      ...overrides,
    },
  });
  writeManifest(root, "packages/sytui", {
    name: "@synthryn/sytui",
    scripts: {
      "build:native": "node scripts/build-native.mjs --cargo-jobs auto",
      test: "node ../../scripts/check/run-prepared-package-tests.mjs && vitest run --config vitest.config.ts && pnpm run test:pty",
      "test:pty": "node ../../scripts/check/run-each-script.mjs test:one test:two",
      "test:one": "node --test --test-concurrency=1 test/one-pty.test.mjs",
      "test:two": "node --test --test-concurrency=1 test/two-pty.test.mjs",
      "pack:check": "node ../sytui/scripts/pack-check.mjs",
    },
  });
  writeManifest(root, "showcase", {
    name: "@synthryn/sytui-showcase",
    scripts: {
      build: "tsc -p tsconfig.build.json",
      test: "pnpm run build && vitest run --config vitest.config.ts && node --test test/pty.test.mjs",
      "pack:check": "pnpm run build && node ../../scripts/release/pack-check-showcase.mjs",
    },
  });
  return root;
}

function graphOf(root, cpus = 8, env = {}) {
  const tasks = buildCheckGraph({ root, cpus, env: { PATH: "/usr/bin", ...env } });
  const named = (needle) => {
    const matches = tasks.filter((entry) => entry.id.includes(needle));
    assert.equal(matches.length, 1, `${needle} matched ${matches.length} tasks`);
    return matches[0];
  };
  return { tasks, named };
}

void test("chains split on && except compound shell commands", () => {
  assert.deepEqual(splitChain("a && b  &&   c"), ["a", "b", "c"]);
  assert.deepEqual(splitChain("a && b | c"), ["a && b | c"]);
  assert.deepEqual(splitChain("a || b && c"), ["a || b && c"]);
});

void test("static checks have no deps, post-build gates wait for TypeScript, tests wait for recorded outputs", () => {
  const root = fixture();
  try {
    const { named } = graphOf(root);
    assert.deepEqual(named("scripts/static.mjs --check").deps, []);
    assert.deepEqual(named("static.test.mjs").deps, []);
    const typescript = named("pnpm run build:typescript");
    assert.deepEqual(
      new Set(typescript.deps),
      new Set([named("scripts/static.mjs --check").id, named("static.test.mjs").id]),
      "the dist-cleaning build waits for every gate that precedes it in the serial chain",
    );
    assert.deepEqual(named("tsc -p tsconfig.json").deps, [typescript.id]);

    const record = named("check-prepared.mjs record");
    assert.deepEqual(
      new Set(record.deps),
      new Set([
        named("check-prepared.mjs capture").id,
        typescript.id,
        named("build-native.mjs").id,
        named("native-packages.mjs").id,
      ]),
    );
    assert.deepEqual(
      new Set(named("native-packages.mjs").deps),
      new Set([typescript.id, named("build-native.mjs").id]),
      "staged native packages are rewritten after every build that changes host provenance",
    );
    const before = graphOf(root).tasks.find(
      (entry) =>
        entry.command.endsWith("check-prepared.mjs assert") && entry.deps.includes(record.id),
    );
    assert.ok(before);
    for (const needle of ["scripts/a.test.mjs", "vitest run", "one-pty.test.mjs"]) {
      for (const entry of graphOf(root).tasks.filter((candidate) =>
        candidate.id.includes(needle),
      )) {
        assert.ok(entry.deps.includes(before.id), `${entry.id} must wait for the prepared outputs`);
        assert.equal(entry.env.SYTUI_USE_PREPARED_OUTPUTS, "1");
      }
    }
    assert.deepEqual(named("docs-examples.mjs").deps, [record.id]);
    assert.deepEqual(named("pack-check.mjs").deps, [record.id]);
    assert.equal(
      named("pack-check.mjs").env.npm_package_json,
      join(root, "packages/sytui/package.json"),
      "pack checks resolve their target package from npm_package_json",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("node --test files become separate tasks and --test-concurrency=1 files share a lock", () => {
  const root = fixture();
  try {
    const { tasks, named } = graphOf(root);
    assert.notEqual(named("scripts/a.test.mjs").id, named("scripts/b.test.mjs").id);
    const [one, two] = [named("one-pty.test.mjs"), named("two-pty.test.mjs")];
    assert.deepEqual(one.locks, ["pty"], "terminal suites rely on the shared pty lock alone");
    assert.deepEqual(one.locks, two.locks);
    const showcaseTests = named("showcase :: node --test test/pty.test.mjs");
    assert.deepEqual(showcaseTests.locks, ["pty"], "terminal suites share the pty lanes");
    assert.equal(LOCK_PERMITS.pty, PTY_LANES);
    assert.equal(showcaseTests.cpu, 1, "a lane costs one CPU slot");
    assert.equal(graphOf(root, 3).named("test/pty.test.mjs").cpu, 1);
    assert.deepEqual(named("scripts/a.test.mjs").locks, []);
    assert.equal(
      tasks.filter((entry) => entry.id.includes("run-prepared-package-tests")).length,
      0,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("showcase builds run once and gate both the showcase tests and its pack check", () => {
  const root = fixture();
  try {
    const { tasks, named } = graphOf(root);
    const build = named("showcase :: tsc -p tsconfig.build.json");
    assert.ok(named("showcase :: vitest").deps.includes(build.id));
    assert.ok(named("showcase :: node --test test/pty.test.mjs").deps.includes(build.id));
    assert.ok(named("pack-check-showcase.mjs").deps.includes(build.id));
    const prepared = tasks.find(
      (entry) => entry.command.endsWith("check-prepared.mjs assert") && entry.deps.length === 1,
    );
    assert.ok(
      build.deps.includes(prepared.id),
      "the showcase compiles only after the packages are prepared",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("the final prepared-output assertion waits for every test task and nothing else gates on it", () => {
  const root = fixture();
  try {
    const { tasks, named } = graphOf(root);
    const final = named("prepared outputs unchanged by tests");
    const testTasks = tasks.filter(
      (entry) =>
        entry.env.SYTUI_USE_PREPARED_OUTPUTS === "1" &&
        entry.id !== final.id &&
        !entry.command.includes("check-prepared"),
    );
    assert.ok(testTasks.length >= 6);
    for (const entry of testTasks) assert.ok(final.deps.includes(entry.id), entry.id);
    assert.deepEqual(
      tasks.filter((entry) => entry.deps.includes(final.id)),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("native cargo jobs follow the CPU budget, capped at the producer maximum", () => {
  const root = fixture();
  try {
    assert.match(graphOf(root, 16).named("build-native.mjs").command, /--cargo-jobs 4$/u);
    assert.match(graphOf(root, 3).named("build-native.mjs").command, /--cargo-jobs 3$/u);
    assert.match(graphOf(root, 1).named("build-native.mjs").command, /--cargo-jobs 1$/u);
    assert.equal(graphOf(root, 16).named("build-native.mjs").cpu, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("vitest worker count follows SYTUI_VITEST_MAX_WORKERS and the CPU budget", () => {
  const root = fixture();
  try {
    const pinned = graphOf(root, 16, { SYTUI_VITEST_MAX_WORKERS: "1" }).named(
      "packages/sytui :: vitest",
    );
    assert.equal(pinned.cpu, 1);
    assert.equal(pinned.env.SYTUI_VITEST_MAX_WORKERS, undefined);
    const derived = graphOf(root, 2).named("packages/sytui :: vitest");
    assert.equal(derived.cpu, 2);
    assert.equal(derived.env.SYTUI_VITEST_MAX_WORKERS, "2");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("a changed native build script or gate shape is rejected instead of silently skipped", () => {
  const root = fixture();
  try {
    writeManifest(root, "packages/sytui", {
      name: "@synthryn/sytui",
      scripts: { "build:native": "node scripts/build-native.mjs" },
    });
    assert.throws(() => graphOf(root), /--cargo-jobs auto/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const noBuild = fixture({ "check:serial": "pnpm run static && pnpm run test:prepared" });
  try {
    assert.throws(() => graphOf(noBuild), /before `pnpm run test:prepared`/u);
  } finally {
    rmSync(noBuild, { recursive: true, force: true });
  }
});

void test("selecting a task pulls in its transitive dependencies only", () => {
  const root = fixture();
  try {
    const { tasks } = graphOf(root);
    const selected = selectTasks(tasks, /scripts\/a\.test\.mjs/u).map((entry) => entry.command);
    assert.ok(selected.some((command) => command.endsWith("check-prepared.mjs record")));
    assert.ok(selected.some((command) => command.includes("build-native.mjs")));
    assert.ok(
      selected.every(
        (command) => !command.includes("scripts/b.test.mjs") && !command.includes("pack-check"),
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("skipping a task removes it and releases its dependents", () => {
  const root = fixture();
  try {
    const { tasks } = graphOf(root);
    const remaining = skipTasks(tasks, /build-native\.mjs/u);
    const native = tasks.find((entry) => entry.command.includes("build-native.mjs"));
    assert.ok(
      remaining.every((entry) => entry.id !== native.id && !entry.deps.includes(native.id)),
    );
    assert.equal(remaining.length, tasks.length - 1);
    const record = remaining.find((entry) => entry.command.endsWith("check-prepared.mjs record"));
    assert.equal(record.deps.length, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("the repository gate expands into an acyclic graph that plans the package pack check", () => {
  const tasks = buildCheckGraph({ root: ROOT, cpus: 8, env: { PATH: process.env.PATH ?? "" } });
  assert.equal(
    criticalPaths(tasks).size,
    tasks.length,
    "graph validates: no cycles, no unknown deps",
  );
  assert.ok(
    tasks.some(
      (entry) => entry.id.startsWith("packages/sytui ::") && /pack-check/u.test(entry.command),
    ),
    "packages/sytui pack check is planned",
  );
});

void test("cargo steps share a lock and the packed starter install takes the whole CPU budget", () => {
  const tasks = buildCheckGraph({ root: ROOT, cpus: 8, env: { PATH: process.env.PATH ?? "" } });
  const locked = tasks
    .filter((task) => task.locks.includes("cargo"))
    .map((task) => task.command)
    .toSorted((left, right) => left.localeCompare(right));
  assert.deepEqual(
    locked.filter((command) => !/check-protocol-spec/u.test(command)),
    [
      "node --test scripts/release/local-package-bundle.test.mjs",
      "node scripts/build-native.mjs --cargo-jobs 4",
      "node scripts/check/check-rust.mjs --build",
      "node scripts/check/check-rust.mjs --static",
    ],
  );
  assert.equal(locked.length, 5);
  const starter = tasks.find((task) => task.command.includes("starter-import.test.mjs"));
  assert.equal(starter?.cpu, 8);
});

void test("the Rust gate runs in the graph: its test shards wait for the test build and the packages", () => {
  const tasks = buildCheckGraph({ root: ROOT, cpus: 8, env: { PATH: process.env.PATH ?? "" } });
  const step = (scope) => tasks.find((task) => task.command.endsWith(`check-rust.mjs --${scope}`));
  const shards = tasks.filter((task) =>
    /check-rust\.mjs --run --shard=\d+\/3$/u.test(task.command),
  );
  assert.equal(step("static").env.CARGO_BUILD_JOBS, "3");
  assert.equal(shards.length, 3);
  for (const shard of shards) {
    assert.ok(shard.deps.includes(step("build").id));
    assert.ok(shard.deps.some((id) => id.endsWith("check-prepared.mjs record")));
    assert.equal(shard.locks.length, 0);
  }
});

void test("the repository gate plans the terminal suites on pty lanes and the script suites", () => {
  const { named } = graphOf(ROOT);
  for (const file of [
    "cursor-probe-pty",
    "run-exit-pty",
    "native-mouse-restore-pty",
    "stalled-output-pty",
  ]) {
    const task = named(`test/${file}.test.mjs`);
    assert.ok(task.locks.includes("pty"), file);
    assert.equal(task.cpu, 1, file);
  }
  for (const file of [
    "scripts/check/check-graph.test.mjs",
    "scripts/check/check-parallel.test.mjs",
    "scripts/check/check-scheduler.test.mjs",
    "scripts/bench/run.test.mjs",
    "scripts/bench/completion.test.mjs",
  ]) {
    assert.ok(named(file), file);
  }
});

void test("a failed script does not hide the ones after it", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-each-script-"));
  const runner = join(import.meta.dirname, "run-each-script.mjs");
  const run = (...names) =>
    spawnSync(process.execPath, [runner, ...names], { cwd: root, encoding: "utf8" });
  try {
    writeManifest(root, ".", { scripts: { last: "echo ran-last" } });
    writeManifest(root, "inner", {
      scripts: {
        all: "node ../scripts/check/run-each-script.mjs red green also-red",
        red: "echo ran-red && exit 3",
        green: "echo ran-green",
        "also-red": "exit 1",
      },
    });
    const mixed = run("inner#all", "last");
    assert.equal(mixed.status, 1);
    assert.match(mixed.stdout, /ran-red[\s\S]*ran-green[\s\S]*ran-last/u);
    assert.ok(mixed.stderr.endsWith("\nFailed scripts:\n  inner: red\n  inner: also-red\n"));
    assert.equal(run("inner#green", "last").status, 0);
    assert.notEqual(run("absent").status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
