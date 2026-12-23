#!/usr/bin/env node

// Test-quality lint: `pnpm run lint:tests [--all] [paths...]`.
//
// Any finding exits 1, as do tool failures: unreadable or unparsable targets,
// a missing or invalid oxlint config, an oxlint crash, or an empty selection.
//
// Rules:
// - eslint(no-self-compare): built-in oxlint rule for `a === a` style
//   comparisons, configured by scripts/check/lint-tests.oxlintrc.json.
// - constant-assertion: `expect(x).toBe(x)`, `expect(true).toBe(true)`,
//   `assert.equal(1, 1)`, `assert.ok(true)`. Always-failing constants are
//   treated as intentional failure markers and are not reported.
// - source-spelling-assertion: text assertions (`toContain`, `toMatch`,
//   `assert.match`, `.includes`, `regex.test`) over an implementation file read
//   with `readFile`/`readFileSync`. The path must resolve statically from the
//   test module or the working directory to a script or runtime source. Exempt
//   contracts: `.d.ts`, tests, files under `dist/`, `spec/`, `fixtures/`,
//   `generated/`, `vendor/`, or test directories, files named `*generated*`,
//   and paths rooted in temporary or computed directories (generator output).
// - vacuous-collection-assertion: `expect(xs.every(...)).toBe(true)`,
//   `assert.ok(xs.every(...))`, and loops or `forEach` callbacks that assert per
//   item inside a test, unless another assertion in the same test checks `xs`
//   or a length-preserving alias (length, contents, a derived value), the test
//   calls `expect.assertions`, `expect.hasAssertions`, or `t.plan`, `xs` is a
//   non-empty literal or always `push`ed before the loop, or `xs` is a
//   module-level or imported SCREAMING_CASE table. Express empty-set invariants
//   as `expect(xs.some(bad)).toBe(false)`.
//
// - weak-presence-assertion: `toBeDefined()`, `toBeTruthy()`,
//   `not.toBeUndefined()`, and `not.toBeNull()` on a `get*`/`find*` query
//   (which already throws when nothing matches). Assert the value or structure.
//   `not.toBeNull()` on other nullable values is not reported.
//
// - no-real-sleep: a real timer used as a wait (`setTimeout` promises, sleep
//   helpers, `node:timers/promises`, `scheduler.wait`) with a nonzero delay.
//   Files using fake timers are exempt from this and the wall-clock rule.
// - no-timeout-override: a per-test, suite, or hook time limit.
// - no-wall-clock-assertion: an assertion on elapsed real time.
//
// Assertions count from Vitest `expect`, node:assert (default, namespace,
// `strict`, named imports, `t.assert`), Vitest `assert`, and helpers whose names
// match `expect*`/`assert*` followed by an uppercase letter, digit, or `_`.
// Only JavaScript and TypeScript tests are linted; Rust tests rely on Clippy.
//
// Suppress a reviewed finding, including `no-self-compare`, with
// `// lint-tests-allow <rule>: <reason>` on the reported line or the line
// before it, or `// lint-tests-allow-file <rule>: <reason>` for a whole file.
// A missing reason or unknown rule is itself reported.
//
// Known false positives: per-entry collections that may legitimately be empty
// inside an outer loop, collections filled through a helper (`addCase(...)`),
// and wire-literal conformance or docs-consistency checks that extract text
// from implementation sources. Known misses: unnamed collections such as
// `run()` or `xs.filter(...)`, helper-named calls that mention a collection
// without checking its size, and sources read through wrappers or computed
// paths.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { lintTestSource } from "./lint-tests-rules.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_OXLINT_CONFIG = join(ROOT, "scripts", "check", "lint-tests.oxlintrc.json");
const DEFAULT_LIMIT = 20;
const OXLINT_BATCH = 200;

const SCRIPT_EXTENSION = /\.(?:[cm]?[jt]sx?)$/u;
const DECLARATION_EXTENSION = /\.d\.[cm]?tsx?$/u;
const TEST_NAME = /\.(?:test|spec)(?:-d)?\.[cm]?[jt]sx?$/u;
const TEST_DIRECTORY = new Set(["test", "tests", "__tests__"]);
const SKIPPED_DIRECTORY = new Set([
  ".git",
  ".worktrees",
  "dist",
  "fixtures",
  "__fixtures__",
  "node_modules",
  "target",
]);

export function isTestFile(path) {
  const segments = path.split(/[\\/]/u);
  const name = segments.at(-1) ?? "";
  if (!SCRIPT_EXTENSION.test(name) || DECLARATION_EXTENSION.test(name)) return false;
  if (segments.some((segment) => SKIPPED_DIRECTORY.has(segment))) return false;
  return (
    TEST_NAME.test(name) || segments.slice(0, -1).some((segment) => TEST_DIRECTORY.has(segment))
  );
}

function runGitList(root, pathspec) {
  const argumentsList = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  if (pathspec !== undefined) argumentsList.push("--", pathspec);
  return spawnSync("git", argumentsList, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function listedTestFiles(result, root) {
  return result.stdout
    .split("\0")
    .filter((path) => path.length > 0 && isTestFile(path) && existsSync(join(root, path)))
    .map((path) => join(root, path));
}

function gitTestFiles(root) {
  const result = runGitList(root);
  if (result.error !== undefined)
    throw new Error(`cannot list repository files: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`cannot list repository files: ${result.stderr.trim()}`);
  return listedTestFiles(result, root);
}

function walkTestFiles(directory, files) {
  const entries = readdirSync(directory, { withFileTypes: true }).toSorted((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORY.has(entry.name) && !existsSync(join(path, ".git"))) {
        walkTestFiles(path, files);
      }
    } else if (entry.isFile() && isTestFile(path)) {
      files.push(path);
    }
  }
}

function directoryTestFiles(directory) {
  const repository = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: directory,
    encoding: "utf8",
  });
  if (repository.error === undefined && repository.status === 0) {
    const root = realpathSync(repository.stdout.trim());
    const pathspec = relative(root, realpathSync(directory)) || ".";
    const result = runGitList(root, pathspec);
    if (result.error === undefined && result.status === 0) return listedTestFiles(result, root);
  }
  const files = [];
  walkTestFiles(directory, files);
  return files;
}

function selectFiles(root, paths) {
  if (paths.length === 0) return gitTestFiles(root);
  const files = [];
  for (const input of paths) {
    const path = resolve(input);
    if (!existsSync(path)) throw new Error(`target does not exist: ${input}`);
    if (statSync(path).isDirectory()) files.push(...directoryTestFiles(path));
    else files.push(path);
  }
  return [...new Set(files)];
}

function parseArguments(argv) {
  const options = { all: false, oxlintConfig: DEFAULT_OXLINT_CONFIG, paths: [] };
  for (const argument of argv) {
    if (argument === "--all") options.all = true;
    else if (argument.startsWith("--oxlint-config=")) {
      options.oxlintConfig = resolve(argument.slice("--oxlint-config=".length));
    } else if (argument.startsWith("-")) throw new Error(`unsupported option: ${argument}`);
    else options.paths.push(argument);
  }
  return options;
}

function oxlintBinary() {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve("oxlint/package.json")), "bin", "oxlint");
}

function runOxlintBatch(files, config) {
  const result = spawnSync(
    process.execPath,
    [oxlintBinary(), "--config", config, "--disable-nested-config", "--format", "json", ...files],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error !== undefined)
    throw new Error(`oxlint failed to start: ${result.error.message}`);
  const output = `${result.stdout}\n${result.stderr}`.trim();
  if (result.status !== 0)
    throw new Error(`oxlint exited with status ${String(result.status)}\n${output}`);
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`oxlint produced unreadable output\n${output}`, { cause: error });
  }
  if (!Array.isArray(report.diagnostics))
    throw new Error(`oxlint produced no diagnostics list\n${output}`);
  return report.diagnostics;
}

function runOxlint(files, config) {
  if (!existsSync(config)) throw new Error(`oxlint config does not exist: ${config}`);
  const findings = [];
  for (let index = 0; index < files.length; index += OXLINT_BATCH) {
    for (const diagnostic of runOxlintBatch(files.slice(index, index + OXLINT_BATCH), config)) {
      const [label] = diagnostic.labels ?? [];
      const position = label?.span ?? { line: 1, column: 1 };
      if (diagnostic.severity !== "warning" || typeof diagnostic.code !== "string") {
        throw new Error(
          `oxlint reported a failure in ${diagnostic.filename}: ${diagnostic.message}`,
        );
      }
      findings.push({
        file: resolve(diagnostic.filename),
        rule: diagnostic.code.replace(/^eslint\((.+)\)$/u, "$1"),
        line: position.line,
        column: position.column,
        message: diagnostic.message,
      });
    }
  }
  return findings;
}

function runLintTests({ root, paths, oxlintConfig }) {
  const files = selectFiles(root, paths);
  if (files.length === 0) throw new Error("no test files selected");
  const findings = [];
  const failures = [];
  const allowances = new Map();
  for (const file of files) {
    let source;
    try {
      source = readFileSync(file, "utf8");
    } catch (error) {
      failures.push(
        `${file}: cannot read: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    const result = lintTestSource(file, source, { root });
    for (const message of result.parseErrors) failures.push(`${file}: parse error: ${message}`);
    for (const diagnostic of result.diagnostics) findings.push({ file, ...diagnostic });
    allowances.set(file, result.allowed);
  }
  if (failures.length > 0) throw new Error(failures.join("\n"));
  for (const finding of runOxlint(files, oxlintConfig)) {
    if (allowances.get(finding.file)?.(finding.rule, finding.line) !== true) findings.push(finding);
  }
  findings.sort(
    (left, right) =>
      (left.file < right.file ? -1 : left.file > right.file ? 1 : 0) ||
      left.line - right.line ||
      left.column - right.column,
  );
  return { files, findings };
}

function displayPath(path) {
  const relativePath = relative(process.cwd(), path);
  return relativePath.startsWith("..") ? path : relativePath.split(sep).join("/");
}

function countBy(findings, key) {
  const counts = new Map();
  for (const finding of findings) counts.set(key(finding), (counts.get(key(finding)) ?? 0) + 1);
  return [...counts].toSorted((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1));
}

function formatReport({ files, findings }, { limit }) {
  const lines = [];
  const shown = limit === null ? findings : findings.slice(0, limit);
  for (const finding of shown) {
    lines.push(
      `${displayPath(finding.file)}:${finding.line}:${finding.column}: ${finding.rule}: ${finding.message}`,
    );
  }
  if (shown.length < findings.length) {
    lines.push(
      `... ${findings.length - shown.length} more; pass --all or target paths to list them`,
    );
  }
  const rules = countBy(findings, (finding) => finding.rule)
    .map(([rule, count]) => `${rule} ${count}`)
    .join(", ");
  const fileCount = new Set(findings.map((finding) => finding.file)).size;
  lines.push(
    `lint:tests: ${findings.length} finding(s) in ${fileCount} of ${files.length} file(s)${
      rules.length > 0 ? ` (${rules})` : ""
    }`,
  );
  if (limit !== null && findings.length > limit) {
    const top = countBy(findings, (finding) => displayPath(finding.file))
      .slice(0, 5)
      .map(([file, count]) => `${file} ${count}`)
      .join(", ");
    lines.push(`lint:tests: top files: ${top}`);
  }
  return `${lines.join("\n")}\n`;
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    const options = parseArguments(process.argv.slice(2));
    const result = runLintTests({
      root: process.cwd(),
      paths: options.paths,
      oxlintConfig: options.oxlintConfig,
    });
    const limit = options.all || options.paths.length > 0 ? null : DEFAULT_LIMIT;
    process.stdout.write(formatReport(result, { limit }));
    if (result.findings.length > 0) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(
      `lint:tests: error: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
