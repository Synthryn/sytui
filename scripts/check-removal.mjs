#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Retired TypeScript layout and text modules. */
export const REMOVAL_RULES = Object.freeze({
  paths: Object.freeze([
    "packages/sytui-core/src/cell-text.ts",
    "packages/sytui-core/src/input-line-break.ts",
    "packages/sytui-core/src/layout-solver-errors.ts",
    "packages/sytui-core/src/layout-solver-math.ts",
    "packages/sytui-core/src/layout-solver-types.ts",
    "packages/sytui-core/src/layout-solver-validation.ts",
    "packages/sytui-core/src/layout-solver.ts",
    "packages/sytui-core/src/layout.ts",
    "packages/sytui-core/src/line-break-grapheme.ts",
    "packages/sytui-core/src/line-break-rules.ts",
    "packages/sytui-core/src/line-break-types.ts",
    "packages/sytui-core/src/line-break.ts",
    "packages/sytui-core/src/render-pipeline-cache.ts",
    "packages/sytui-core/src/render-pipeline-reuse.ts",
    "packages/sytui-core/src/unicode-class.ts",
    "packages/sytui-core/src/unicode-data.ts",
    "packages/sytui-core/src/unicode-grapheme.ts",
    "packages/sytui-core/src/unicode-input.ts",
    "packages/sytui-core/src/unicode-render.ts",
    "packages/sytui-core/src/unicode-segmentation.ts",
    "packages/sytui-core/src/unicode-types.ts",
    "packages/sytui-core/src/unicode-width.ts",
    "packages/sytui-core/src/unicode.ts",
  ]),
  modules: Object.freeze([
    "cell-text",
    "input-line-break",
    "layout-solver-errors",
    "layout-solver-math",
    "layout-solver-types",
    "layout-solver-validation",
    "layout-solver",
    "layout",
    "line-break-grapheme",
    "line-break-rules",
    "line-break-types",
    "line-break",
    "render-pipeline-cache",
    "render-pipeline-reuse",
    "unicode-class",
    "unicode-data",
    "unicode-grapheme",
    "unicode-input",
    "unicode-render",
    "unicode-segmentation",
    "unicode-types",
    "unicode-width",
    "unicode",
  ]),
  symbols: Object.freeze([
    "analyzeLineBreaks",
    "cellWidth",
    "createSceneRenderCache",
    "getUnicodeProfile",
    "inputLineBreakLength",
    "inputLineRanges",
    "LINE_BREAK_PROFILE",
    "renderUnicode",
    "segmentUnicode",
    "solveLayout",
    "truncateGraphemes",
    "truncateToCells",
    "UNICODE_PROFILES",
    "wrapLineBreaks",
    "wrapToCells",
  ]),
});

export const REMOVED_ENGINE_PATHS = REMOVAL_RULES.paths;

const TEXT_FILE = /\.(?:cjs|css|d\.ts|js|json|mjs|md|mdx|map|rs|toml|ts|tsx|ya?ml)$/u;
const GENERATED_DIRECTORIES = new Set([
  ".agents",
  ".cache",
  ".codegraph",
  ".git",
  "coverage",
  "dist",
  "node_modules",
  "target",
]);
const PRIVATE_FILES = new Set(["AGENTS.md", "PLAN.md"]);
const GUARD_PATH = "scripts/check-removal.mjs";

// These files remain until their native replacements are integrated.
const PENDING_SOURCE_PATHS = new Set([
  "packages/sytui-core/src/frame.ts",
  "packages/sytui-core/src/render-artifacts.ts",
  "packages/sytui-core/src/render-composition-input-cursor.ts",
  "packages/sytui-core/src/render-composition-input-offsets.ts",
  "packages/sytui-core/src/render-composition-input-viewport.ts",
  "packages/sytui-core/src/render-composition-input.ts",
  "packages/sytui-core/src/render-composition.ts",
  "packages/sytui-core/src/render-interaction.ts",
  "packages/sytui-core/src/render-layout.ts",
  "packages/sytui-core/src/render-pipeline-delta.ts",
  "packages/sytui-core/src/render-pipeline-options.ts",
  "packages/sytui-core/src/render-pipeline.ts",
  "packages/sytui-core/src/render-shared.ts",
  "packages/sytui-core/test/accessibility-projection.test.ts",
  "packages/sytui-core/test/frame.test.ts",
  "packages/sytui-core/test/render-interaction.test.ts",
  "packages/sytui-jsx/test/jsx-runtime.test.ts",
  "packages/sytui-jsx/src/render.ts",
  "packages/sytui-testing/src/benchmarks-workloads.ts",
  "packages/sytui-testing/src/component-renderer-commit.ts",
  "packages/sytui-testing/src/component-renderer-native.ts",
  "packages/sytui-testing/src/component-renderer-types.ts",
  "packages/sytui-testing/src/diagnostics-capture.ts",
  "packages/sytui-testing/src/diagnostics-render.ts",
  "packages/sytui-testing/src/diagnostics-visual-types.ts",
  "packages/sytui-testing/src/diagnostics-visual.ts",
]);

const PENDING_PACKED_BASENAMES = new Set([
  "benchmarks-workloads",
  "component-renderer-commit",
  "component-renderer-native",
  "component-renderer-types",
  "diagnostics-capture",
  "diagnostics-render",
  "diagnostics-visual",
  "diagnostics-visual-types",
  "render-artifacts",
  "render-composition",
  "render-composition-input",
  "render-composition-input-cursor",
  "render-composition-input-offsets",
  "render-composition-input-viewport",
  "render-interaction",
  "render-layout",
  "render-pipeline",
  "render-pipeline-delta",
  "render-pipeline-options",
  "render-shared",
  "render",
]);

// These test fixtures intentionally assert that the removed exports stay
// absent. They are checked separately by the core package's negative tests.
const INTENTIONAL_SOURCE_PATHS = new Set([
  "packages/sytui-core/test/layout-engine-removal.test.ts",
  "packages/sytui-core/test/public-import.test.mjs",
]);

const EXEMPT_SOURCE_PATHS = new Set([...PENDING_SOURCE_PATHS, ...INTENTIONAL_SOURCE_PATHS]);

function mergedRules(additionalRules) {
  const rules = [REMOVAL_RULES, ...(additionalRules ?? [])];
  return {
    paths: uniqueStrings(rules.flatMap((rule) => rule.paths ?? [])),
    modules: uniqueStrings(rules.flatMap((rule) => rule.modules ?? [])),
    symbols: uniqueStrings(rules.flatMap((rule) => rule.symbols ?? [])),
  };
}

function uniqueStrings(values) {
  return [...new Set(values.filter((value) => typeof value === "string" && value.length > 0))];
}

function sourceFiles(root) {
  const files = [];
  const visit = (directory) => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (cause) {
      throw new Error(`cannot inspect removal inventory directory ${directory}`, { cause });
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (GENERATED_DIRECTORIES.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (TEXT_FILE.test(entry.name) && !PRIVATE_FILES.has(entry.name)) files.push(path);
    }
  };
  visit(root);
  return files;
}

function relativePath(root, path) {
  return relative(root, path).split(sep).join("/");
}

function moduleReferencePatterns(moduleName, allowRelative) {
  const escaped = escapeRegExp(moduleName);
  const extension = "(?:\\.(?:d\\.ts|tsx?|m?js|cjs|map))?";
  const patterns = [
    new RegExp(
      `(?:\\b(?:import|require(?:\\.resolve)?|createRequire)\\s*\\(\\s*|\\b(?:from|export\\s+[^;]*?from)\\s*)['\\x22\\x60](?:@sytui/core/|(?:\\.{0,2}/)+sytui-core/src/)${escaped}${extension}['\\x22\\x60]`,
      "u",
    ),
    new RegExp(
      `\\b(?:new\\s+URL|import\\.meta\\.resolve)\\s*\\(\\s*['\\x22\\x60](?:@sytui/core/|(?:\\.{0,2}/)+sytui-core/src/)${escaped}${extension}['\\x22\\x60]`,
      "u",
    ),
  ];
  if (allowRelative) {
    patterns.push(
      new RegExp(`['\\x22\\x60]\\.{1,2}/${escaped}${extension}['\\x22\\x60]`, "u"),
      new RegExp(`['\\x22\\x60](?:\\.{1,2}/)+(?:src/)?${escaped}${extension}['\\x22\\x60]`, "u"),
    );
  }
  return patterns;
}

function sourceViolations(path, text, rules) {
  const violations = [];
  for (const removedPath of rules.paths) {
    if (
      new RegExp(
        `(?:^|[\\s'\\x22\\x60])${escapeRegExp(removedPath)}(?=$|[\\s'\\x22\\x60])`,
        "u",
      ).test(text)
    ) {
      violations.push(`removed path ${removedPath}`);
    }
  }
  for (const moduleName of rules.modules) {
    const allowRelative = path.includes("packages/sytui-core/") || path === "@sytui/core";
    if (moduleReferencePatterns(moduleName, allowRelative).some((pattern) => pattern.test(text))) {
      violations.push(`removed module ${moduleName}`);
    }
  }
  for (const symbol of rules.symbols) {
    if (new RegExp(`\\b${escapeRegExp(symbol)}\\b`, "u").test(text)) {
      violations.push(`removed symbol ${symbol}`);
    }
  }
  return [...new Set(violations)];
}

function assertRepositoryRemoval(root, additionalRules = []) {
  const repositoryRoot = resolve(root);
  const rules = mergedRules(additionalRules);
  for (const path of rules.paths) {
    if (existsSync(join(repositoryRoot, path))) {
      throw new Error(`removed engine path exists: ${path}`);
    }
  }
  const violations = [];
  for (const path of sourceFiles(repositoryRoot)) {
    const relativeValue = relativePath(repositoryRoot, path);
    if (relativeValue === GUARD_PATH || EXEMPT_SOURCE_PATHS.has(relativeValue)) continue;
    const text = readText(path);
    if (text === null) continue;
    for (const violation of sourceViolations(relativeValue, text, rules)) {
      violations.push(`${relativeValue}: ${violation}`);
    }
  }
  if (violations.length > 0) {
    throw new Error(
      `repository removal inventory contains retired layout/text references:\n${violations
        .toSorted()
        .map((value) => `- ${value}`)
        .join("\n")}`,
    );
  }
}

function assertPackedRemoval(name, files, contents = new Map(), additionalRules = []) {
  const rules = mergedRules(additionalRules);
  const moduleNames = rules.paths
    .filter((path) => path.includes("/src/"))
    .map((path) => basename(path).replace(/\.tsx?$/u, ""));
  for (const path of files) {
    const fileName = basename(path);
    const stem = fileName.replace(/\.(?:d\.ts|tsx?|m?js|cjs|map)$/u, "");
    const segments = path.split(/[\\/]/u);
    if (moduleNames.includes(stem) && !PENDING_PACKED_BASENAMES.has(stem)) {
      throw new Error(`packed ${name} includes a removed engine module: ${path}`);
    }
    if (
      segments.some(
        (segment) => moduleNames.includes(segment) && !PENDING_PACKED_BASENAMES.has(segment),
      )
    ) {
      throw new Error(`packed ${name} includes a removed engine module: ${path}`);
    }
  }
  const violations = [];
  if (contents instanceof Map) {
    for (const [path, value] of contents) {
      if (!TEXT_FILE.test(path) || typeof value !== "string") continue;
      const stem = basename(path).replace(/\.(?:d\.ts|tsx?|m?js|cjs|map)$/u, "");
      if (PENDING_PACKED_BASENAMES.has(stem)) continue;
      const sourcePath = name === "@sytui/core" ? "@sytui/core" : path;
      for (const violation of sourceViolations(sourcePath, value, rules)) {
        violations.push(`${path}: ${violation}`);
      }
    }
  }
  if (violations.length > 0) {
    throw new Error(
      `packed ${name} contains retired layout/text references:\n${violations
        .toSorted()
        .map((value) => `- ${value}`)
        .join("\n")}`,
    );
  }
}

function readText(path) {
  const bytes = readFileSync(path);
  if (bytes.includes(0)) return null;
  return bytes.toString("utf8");
}

function escapeRegExp(value) {
  return value.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
}

export { assertPackedRemoval, assertRepositoryRemoval };

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assertRepositoryRemoval(resolve(import.meta.dirname, ".."));
    process.stdout.write("removed layout/text check passed\n");
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
