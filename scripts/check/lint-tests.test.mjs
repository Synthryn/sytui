import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isTestFile } from "./lint-tests.mjs";
import { lintTestSource } from "./lint-tests-rules.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "lint-tests.mjs");
const ROOT = "/repo";
const TEST_FILE = "/repo/packages/demo/test/demo.test.ts";

// Fixture lines ending in `// flag:<rule>` are the only expected findings.
function expectedFindings(source) {
  return source.split("\n").flatMap((line, index) => {
    const match = /\/\/ flag:([a-z-]+)\s*$/u.exec(line);
    return match === null ? [] : [`${index + 1} ${match[1]}`];
  });
}

function actualFindings(source, filename = TEST_FILE) {
  const result = lintTestSource(filename, source, { root: ROOT });
  assert.deepEqual(result.parseErrors, []);
  return result.diagnostics.map(({ line, rule }) => `${line} ${rule}`);
}

function assertFixture(source, filename = TEST_FILE) {
  const expected = expectedFindings(source);
  assert.ok(expected.length > 0, "fixture must contain at least one expected finding");
  assert.deepEqual(actualFindings(source, filename), expected);
}

function assertClean(source, filename = TEST_FILE) {
  assert.deepEqual(actualFindings(source, filename), []);
}

function withTemporaryDirectory(run) {
  const directory = mkdtempSync(join(tmpdir(), "sytui-lint-tests-"));
  try {
    return run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function writeFixture(directory, path, source) {
  const file = join(directory, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
  return file;
}

function runCli(args, cwd) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8" });
}

function initializeGit(directory) {
  const result = spawnSync("git", ["init", "--quiet"], { cwd: directory, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

void test("constant-assertion reports Vitest and node:assert comparisons that cannot fail", () => {
  assertFixture(`import { expect, it } from "vitest";
import assert, { deepStrictEqual } from "node:assert/strict";
import { strict as legacyStrict } from "node:assert";
it("constants", (t) => {
  const value = compute();
  expect(value).toBe(value); // flag:constant-assertion
  expect(state.items).toEqual(state.items); // flag:constant-assertion
  expect(true).toBe(true); // flag:constant-assertion
  expect([1, "a"]).toEqual([1, "a"]); // flag:constant-assertion
  expect("abc").toContain("b"); // flag:constant-assertion
  expect(1).not.toBe(2); // flag:constant-assertion
  expect(null).toBeNull(); // flag:constant-assertion
  assert.equal(value, value); // flag:constant-assertion
  assert.ok(true); // flag:constant-assertion
  assert(1); // flag:constant-assertion
  assert.strictEqual(1, 1); // flag:constant-assertion
  deepStrictEqual(value, value); // flag:constant-assertion
  legacyStrict.deepEqual({ a: 1 }, { a: 1 }); // flag:constant-assertion
  t.assert.deepEqual([1], [1]); // flag:constant-assertion
  expect(value).toBe(1);
  expect(false).toBe(true);
  assert.ok(false, "unreachable");
  expect(make()).toEqual(make());
  expect(value).not.toBe(value);
  expect(LIMIT).toBe(4);
  expect(true).toBe(isReady(value));
  assert.equal(value.length, 1);
  expect(value).toBe(other);
});
`);
});

void test("source-spelling-assertion reports text assertions over implementation sources", () => {
  assertFixture(`import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { expect, it } from "vitest";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const RUNTIME = join(ROOT, "src", "runtime.ts");
it("reads sources", async () => {
  const source = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
  const runtime = readFileSync(RUNTIME, "utf8");
  const native = await readFile(join(ROOT, "../../crates/core/src/lib.rs"), "utf8");
  const section = runtime.slice(0, runtime.indexOf("export"));
  expect(source).toContain("run("); // flag:source-spelling-assertion
  expect(source).not.toMatch(/legacy/u); // flag:source-spelling-assertion
  assert.match(section, /export const/u); // flag:source-spelling-assertion
  assert.ok(native.includes("pub fn")); // flag:source-spelling-assertion
  expect(/render\\(/u.test(runtime)).toBe(true); // flag:source-spelling-assertion
  expect(readFileSync(join(ROOT, "scripts/build.mjs"), "utf8")).toContain("x"); // flag:source-spelling-assertion
  expect(source).toBe(expectedGoldenText);
  expect(source.length).toBeGreaterThan(0);
});
`);
});

void test("source-spelling-assertion exempts generated, compiled, spec, fixture, and helper text", () => {
  assertFixture(`import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
const read = (url) => readFileSync(url, "utf8");
it("reads contracts", () => {
  const output = mkdtempSync(join(tmpdir(), "starter-"));
  expect(readFileSync(join(output, "src/app.tsx"), "utf8")).toContain("export");
  expect(readFileSync(new URL("../dist/index.js", import.meta.url), "utf8")).toContain("export");
  expect(readFileSync(new URL("../../../spec/protocol.ts", import.meta.url), "utf8")).toContain("export");
  expect(readFileSync(new URL("../src/table.generated.ts", import.meta.url), "utf8")).toContain("export");
  expect(readFileSync(new URL("./fixtures/component.tsx", import.meta.url), "utf8")).toContain("export");
  expect(readFileSync(new URL("./support/helper.ts", import.meta.url), "utf8")).toContain("export");
  expect(readFileSync(new URL("../src/public.d.ts", import.meta.url), "utf8")).toContain("export");
  expect(readFileSync(new URL("../README.md", import.meta.url), "utf8")).toContain("export");
  expect(readFileSync(new URL("./other.test.ts", import.meta.url), "utf8")).toContain("export");
  expect(readFileSync(new URL(\`../src/\${name}\`, import.meta.url), "utf8")).toContain("export");
  expect(read(new URL("../src/wrapped.ts", import.meta.url))).toContain("export");
  expect(readFileSync(new URL("../src/app.ts", import.meta.url), "utf8")).toContain("export"); // flag:source-spelling-assertion
});
`);
});

void test("weak-presence-assertion reports presence-only matchers and redundant null checks on throwing queries", () => {
  assertFixture(`import { expect, it } from "vitest";
it("weak", async () => {
  expect(view.getByRole("button", { name: "Next" })).toBeDefined(); // flag:weak-presence-assertion
  expect(await view.findByText("done")).not.toBeNull(); // flag:weak-presence-assertion
  expect(getByText("a")).toBeTruthy(); // flag:weak-presence-assertion
  expect(items.find((item) => item.id === 1)).toBeDefined(); // flag:weak-presence-assertion
  expect(result.value).not.toBeUndefined(); // flag:weak-presence-assertion
  expect( // flag:weak-presence-assertion
    compute(),
  ).toBeDefined();
});
`);
});

void test("weak-presence-assertion leaves value assertions and nullable-value checks alone", () => {
  assertClean(`import { expect, it } from "vitest";
it("strong", () => {
  expect(view.getByRole("button", { name: "Next" })).toMatchObject({ role: "button" });
  expect(view.queryByText("done")).not.toBeNull();
  expect(cell.background).not.toBeNull();
  expect(items.find((item) => item.id === 1)).toEqual({ id: 1 });
  expect(value).toBeUndefined();
  expect(value).toBeNull();
  expect(view.getByText("a")).toBeNull();
});
`);
});

void test("weak-presence-assertion honors an allow comment with a reason", () => {
  assertClean(`import { expect, it } from "vitest";
it("guard", () => {
  // lint-tests-allow weak-presence-assertion: narrowing guard before optional chaining
  expect(compute()).toBeDefined();
});
`);
});

void test("allow comments suppress reviewed findings only with a known rule and reason", () => {
  assertFixture(`import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
test("wire literals", () => {
  const source = readFileSync(new URL("../src/codes.rs", import.meta.url), "utf8");
  // lint-tests-allow source-spelling-assertion: wire codes are conformance bytes
  assert.match(source, /E_CLOSED = 7/u);
  assert.match(source, /E_OPEN = 8/u); // lint-tests-allow source-spelling-assertion: same wire table
  assert.ok(true); // lint-tests-allow constant-assertion: this line only
  assert.ok(true); // flag:constant-assertion
  // lint-tests-allow source-spelling-assertion // flag:invalid-allow-comment
  assert.match(source, /E_LIMIT = 9/u); // flag:source-spelling-assertion
  // lint-tests-allow no-such-rule: reason // flag:invalid-allow-comment
  // lint-tests-allow Constant-assertion: reason // flag:invalid-allow-comment
  assert.ok(true); // flag:constant-assertion
});
`);
  assertClean(`// lint-tests-allow-file constant-assertion: fixture documents constants
import assert from "node:assert/strict";
import { test } from "node:test";
test("allowed", () => {
  assert.ok(true);
});
`);
});

void test("vacuous-collection-assertion reports per-item checks without a non-empty guard", () => {
  assertFixture(`import { describe, expect, it } from "vitest";
import assert from "node:assert/strict";
describe("collections", () => {
  it("loops", () => {
    const results = run();
    for (const result of results) expect(result.ok).toBe(true); // flag:vacuous-collection-assertion
    expect(results.every((result) => result.ok)).toBe(true); // flag:vacuous-collection-assertion
    assert.ok(state.events.every(isValid)); // flag:vacuous-collection-assertion
    state.spans.forEach((span) => { // flag:vacuous-collection-assertion
      expect(span.width).toBeGreaterThan(0);
    });
    for (let index = 0; index < rows.length; index += 1) { // flag:vacuous-collection-assertion
      assert.equal(rows[index].kind, "row");
    }
    for (const entry of Object.values(report.entries)) expectBoundedEntry(entry); // flag:vacuous-collection-assertion
    expect(report.entries).toBeInstanceOf(Object);
    assert.ok(rows);
    const sessions = [];
    if (ready) sessions.push(open());
    for (const session of sessions) expect(session.closed).toBe(false); // flag:vacuous-collection-assertion
    const labels = wide ? ["a"] : load();
    for (const label of labels) expect(label).toBeInstanceOf(Object); // flag:vacuous-collection-assertion
  });
  for (const name of names()) {
    it(name, () => expect(name).toBeInstanceOf(Object));
  }
});
function expectAll(items) {
  for (const item of items) expect(item).toBeInstanceOf(Object);
}
`);
});

void test("vacuous-collection-assertion accepts guards, plans, literals, and empty-set invariants", () => {
  assertClean(`import { expect, it } from "vitest";
import assert from "node:assert/strict";
import test from "node:test";
import { PRESET_NAMES } from "../src/presets.js";
const CASES = Object.freeze([{ input: 1 }, { input: 2 }]);
it("length guard before", () => {
  const results = run();
  expect(results).toHaveLength(2);
  for (const result of results) expect(result.ok).toBe(true);
});
it("identity guard after", () => {
  const results = run();
  expect(results.every((result) => result.ok)).toBe(true);
  expect(results.map((result) => result.id)).toEqual(["a", "b"]);
});
it("upward alias guard", async () => {
  const pending = start();
  expect(pending).toHaveLength(4);
  const settled = await Promise.all(pending);
  for (const result of settled) expect(result.ok).toBe(false);
});
it("downward alias guard", () => {
  const results = run();
  const ids = results.map((result) => result.id);
  expect(ids).toEqual(["a", "b", "c", "d"]);
  for (const result of results) expect(result.ok).toBe(false);
});
it("plan", () => {
  expect.assertions(2);
  const results = run();
  for (const result of results) expect(result.ok).toBe(true);
  state.items.forEach((item) => expect(item.ok).toBe(true));
});
it("member guard through owner", () => {
  expect(spy).toHaveBeenCalledTimes(2);
  for (const [call] of spy.mock.calls) expect(call).toBe("x");
});
it("literal and static tables", () => {
  for (const value of [1, 2, 3]) expect(value).toBeGreaterThan(0);
  for (const testCase of CASES) expect(testCase.input).toBeGreaterThan(0);
  for (const name of PRESET_NAMES) expect(name).toBeInstanceOf(Object);
  const waiters = Array.from({ length: 8 }, () => waitForIdle());
  expect(waiters.every((waiter) => waiter === idle)).toBe(true);
});
it("non-empty by construction", () => {
  const anchors = wide ? ["surfaces", "themes"] : ["palette"];
  for (const anchor of anchors) expect(text).toContain(anchor);
  const sessions = [];
  try {
    sessions.push(open(), open());
    for (const session of sessions) expect(session.closed).toBe(false);
  } finally {
    close(sessions);
  }
  const bytes = encode(input);
  for (let split = 0; split <= bytes.length; split += 1) expect(decode(bytes, split)).toEqual(expected);
});
it("empty-set invariant", () => {
  expect(run().some((result) => !result.ok)).toBe(false);
});
test("node:test plan", (t) => {
  t.plan(1);
  const items = rows();
  for (const row of items) assert.equal(row.kind, "row");
});
test("node:test helper guard", () => {
  const rows = load();
  assertNonEmptyRows(rows);
  assert.ok(rows.every((row) => row.kind === "row"));
  const cells = load();
  assert.ok(cells.length > 0);
  for (const cell of cells) assert.ok(cell);
});
it.each([1, 2])("each %i", (value) => {
  const items = expand(value);
  expect(items).toHaveLength(value);
  for (const item of items) expect(item).toBeInstanceOf(Object);
});
`);
});

void test("recognizes every JavaScript and TypeScript test runner layout", () => {
  for (const path of [
    "packages/ui/test/dialog.test.ts",
    "packages/ui/test/dialog.test.tsx",
    "scripts/release/release-check.test.mjs",
    "packages/core/src/parser.spec.js",
    "packages/host/test/ssh-public-api.test-d.ts",
    "packages/host/test/support/process-probe.ts",
    "showcase/test/runtime-smoke.mjs",
    "packages/demo/__tests__/widget.cts",
  ]) {
    assert.equal(isTestFile(path), true, path);
  }
  for (const path of [
    "packages/core/src/parser.ts",
    "packages/host/test/fixtures/hostile-component.ts",
    "packages/host/test/public-types.d.ts",
    "packages/core/dist/test/index.test.js",
    "crates/engine/tests/layout.rs",
    "tools/python/tests/test_app.py",
  ]) {
    assert.equal(isTestFile(path), false, path);
  }
});

void test("runs rule fixtures for TSX, ESM, and spec filenames", () => {
  const source = `import assert from "node:assert/strict";
import { test } from "node:test";
test("constant", () => {
  assert.ok(true); // flag:constant-assertion
});
`;
  for (const filename of [
    "/repo/packages/demo/test/demo.test.tsx",
    "/repo/scripts/demo.test.mjs",
    "/repo/packages/demo/src/demo.spec.js",
  ]) {
    assertFixture(source, filename);
  }
});

void test("reports parse errors instead of findings", () => {
  const result = lintTestSource(TEST_FILE, "it('broken', () => { expect(", { root: ROOT });
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.parseErrors.length, 1);
});

void test("CLI exits non-zero on findings, including built-in oxlint rules", () => {
  withTemporaryDirectory((directory) => {
    writeFixture(
      directory,
      "pkg/test/sample.test.mjs",
      `import assert from "node:assert/strict";
import { test } from "node:test";
test("sample", () => {
  const value = compute();
  assert.ok(value === value);
  assert.equal(value, value);
  // lint-tests-allow no-self-compare: NaN probe
  assert.ok(value !== value || value === 1);
});
`,
    );
    writeFixture(directory, "pkg/src/compute.mjs", "export const compute = () => 1;\n");
    const result = runCli([directory]);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr, "");
    const lines = result.stdout.trim().split("\n");
    assert.equal(lines.length, 3);
    assert.match(lines[0], /sample\.test\.mjs:5:\d+: no-self-compare: /u);
    assert.match(
      lines[1],
      /sample\.test\.mjs:6:3: constant-assertion: `assert\.equal` compares `value`/u,
    );
    assert.equal(
      lines[2],
      "lint:tests: 2 finding(s) in 1 of 1 file(s) (constant-assertion 1, no-self-compare 1)",
    );
  });
});

void test("CLI exits zero when no test has findings", () => {
  withTemporaryDirectory((directory) => {
    writeFixture(
      directory,
      "pkg/test/clean.test.mjs",
      'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("clean", () => {\n  assert.equal(compute(), 1);\n});\n',
    );
    const result = runCli([directory]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /lint:tests: 0 finding\(s\)/u);
  });
});

void test("directory selection excludes worktree metadata and nested repositories", () => {
  withTemporaryDirectory((directory) => {
    initializeGit(directory);
    writeFixture(directory, ".gitignore", "test/ignored.test.mjs\n");
    writeFixture(
      directory,
      "test/selected.test.mjs",
      'import assert from "node:assert/strict";\nassert.ok(true);\n',
    );
    writeFixture(
      directory,
      "test/ignored.test.mjs",
      'import assert from "node:assert/strict";\nassert.ok(true);\n',
    );
    writeFixture(
      directory,
      ".worktrees/x/test/hidden.test.mjs",
      'import assert from "node:assert/strict";\nassert.ok(true);\n',
    );
    const nested = join(directory, "vendor", "nested");
    mkdirSync(nested, { recursive: true });
    initializeGit(nested);
    writeFixture(
      nested,
      "test/hidden.test.mjs",
      'import assert from "node:assert/strict";\nassert.ok(true);\n',
    );

    const linkedDirectory = join(dirname(directory), `${basename(directory)}-link`);
    symlinkSync(directory, linkedDirectory, "dir");
    try {
      const result = runCli([linkedDirectory]);
      assert.equal(result.status, 1, result.stderr);
      assert.doesNotMatch(result.stdout, /\.worktrees|vendor\/nested|ignored\.test/u);
      assert.match(result.stdout, /1 finding\(s\) in 1 of 1 file\(s\)/u);
    } finally {
      rmSync(linkedDirectory, { force: true });
    }
  });
});

void test("CLI truncates default findings and --all prints every finding", () => {
  withTemporaryDirectory((directory) => {
    initializeGit(directory);
    const assertions = Array.from(
      { length: 25 },
      (_, index) => `assert.ok(true, "finding ${String(index + 1)}");`,
    ).join("\n");
    writeFixture(
      directory,
      "test/many.test.mjs",
      `import assert from "node:assert/strict";\n${assertions}\n`,
    );

    const truncated = runCli([], directory);
    assert.equal(truncated.status, 1, truncated.stderr);
    assert.equal(
      truncated.stdout.split("\n").filter((line) => line.includes(": constant-assertion:")).length,
      20,
    );
    assert.match(truncated.stdout, /\.\.\. 5 more; pass --all/u);
    assert.match(truncated.stdout, /lint:tests: top files: test\/many\.test\.mjs 25/u);

    const all = runCli(["--all"], directory);
    assert.equal(all.status, 1, all.stderr);
    assert.equal(
      all.stdout.split("\n").filter((line) => line.includes(": constant-assertion:")).length,
      25,
    );
    assert.doesNotMatch(all.stdout, /\.\.\. \d+ more|lint:tests: top files:/u);
  });
});

void test("CLI fails on unparsable targets, missing targets, and empty selections", () => {
  withTemporaryDirectory((directory) => {
    const broken = writeFixture(directory, "broken/test/broken.test.ts", "it('x', () => {\n");
    const brokenResult = runCli([broken]);
    assert.equal(brokenResult.status, 1);
    assert.match(brokenResult.stderr, /^lint:tests: error: .*broken\.test\.ts: parse error: /mu);

    const missingResult = runCli([join(directory, "missing")]);
    assert.equal(missingResult.status, 1);
    assert.match(missingResult.stderr, /target does not exist/u);

    writeFixture(directory, "empty/src/index.ts", "export {};\n");
    const emptyResult = runCli([join(directory, "empty")]);
    assert.equal(emptyResult.status, 1);
    assert.match(emptyResult.stderr, /no test files selected/u);
  });
});

void test("CLI fails when the built-in rule configuration is invalid or missing", () => {
  withTemporaryDirectory((directory) => {
    const target = writeFixture(
      directory,
      "pkg/test/ok.test.ts",
      'import { expect, it } from "vitest";\nit("x", () => expect(run()).toBe(1));\n',
    );
    const invalidConfig = writeFixture(
      directory,
      "invalid.json",
      JSON.stringify({ rules: { "eslint/no-self-comparison": "warn" } }),
    );
    const invalidResult = runCli([`--oxlint-config=${invalidConfig}`, target]);
    assert.equal(invalidResult.status, 1);
    assert.match(invalidResult.stderr, /oxlint exited with status 1/u);
    assert.match(invalidResult.stderr, /no-self-comparison/u);

    const missingResult = runCli([`--oxlint-config=${join(directory, "absent.json")}`, target]);
    assert.equal(missingResult.status, 1);
    assert.match(missingResult.stderr, /oxlint config does not exist/u);

    const optionResult = runCli(["--deny-warnings", target]);
    assert.equal(optionResult.status, 1);
    assert.match(optionResult.stderr, /unsupported option: --deny-warnings/u);
  });
});

void test("no-real-sleep reports timer waits, including through helpers and imports", () => {
  assertFixture(`import { it } from "vitest";
import { setTimeout as pause } from "node:timers/promises";
import { delay } from "./support.ts";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
it("waits", async () => {
  await new Promise((resolve) => setTimeout(resolve, 50)); // flag:no-real-sleep
  await sleep(100); // flag:no-real-sleep
  await pause(10); // flag:no-real-sleep
  await delay(5); // flag:no-real-sleep
  await sleep(0);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve, reject) => setTimeout(() => reject(new Error("stuck")), 50));
});
`);
});

void test("no-real-sleep leaves files under fake timers alone", () => {
  assertClean(`import { it, vi } from "vitest";
it("advances", async () => {
  vi.useFakeTimers();
  const later = new Promise((resolve) => setTimeout(resolve, 50));
  await vi.advanceTimersByTimeAsync(50);
  await later;
});
`);
});

void test("no-timeout-override reports limits on tests, suites, hooks, and config", () => {
  assertFixture(`import { beforeAll, describe, it, vi } from "vitest";
const options = Object.freeze({ timeout: 5 });
const maybe = skip ? it.skip : it;
vi.setConfig({ testTimeout: 1 }); // flag:no-timeout-override
beforeAll(async () => {}, 30_000); // flag:no-timeout-override
describe("suite", { timeout: 5 }, () => {}); // flag:no-timeout-override
it("number", () => {}, LIMIT); // flag:no-timeout-override
it("options", options, () => {}); // flag:no-timeout-override
maybe("alias", () => {}, 5); // flag:no-timeout-override
it.each([1])("row %s", () => {}, 5); // flag:no-timeout-override
it("plain", { skip }, () => {});
it.each([[1, 2]])("row %s", (a, b) => {});
`);
});

void test("no-wall-clock-assertion reports assertions on elapsed time only", () => {
  assertFixture(`import { expect, it } from "vitest";
import assert from "node:assert/strict";
it("times", () => {
  const before = Date.now();
  const elapsed = performance.now() - started;
  const run = {};
  run.first = performance.now();
  const taken = [];
  taken.push(Date.now() - before);
  expect(elapsed).toBeLessThan(500); // flag:no-wall-clock-assertion
  expect(Date.now() - before).toBeLessThan(500); // flag:no-wall-clock-assertion
  assert.ok(run.first - before < 500); // flag:no-wall-clock-assertion
  expect(Math.max(...taken)).toBeLessThan(5); // flag:no-wall-clock-assertion
  expect(record.at).toBeGreaterThanOrEqual(before);
  expect(format(Date.now() - 60_000)).toBe("1m");
});
`);
});
