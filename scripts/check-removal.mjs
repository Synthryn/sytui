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

/**
 * The removal guard is deliberately additive. A later removal task can pass
 * another rule record to the exported assertions, but no rule can make a
 * stale reference disappear from the inventory.
 */
export const TASK_156_REMOVAL_RULES = Object.freeze({
  paths: Object.freeze([
    "packages/sytui-core/src/frame.ts",
    "packages/sytui-core/src/render-composition.ts",
    "packages/sytui-core/src/render-composition-input.ts",
    "packages/sytui-core/src/render-composition-input-cursor.ts",
    "packages/sytui-core/src/render-composition-input-offsets.ts",
    "packages/sytui-core/src/render-composition-input-viewport.ts",
    "packages/sytui-core/src/render-pipeline-spans.ts",
    "packages/sytui-core/test/frame.test.ts",
    "packages/sytui-host-node/src/encoder.ts",
    "packages/sytui-host-node/src/encoder-colors.ts",
    "packages/sytui-host-node/src/encoder-diff.ts",
    "packages/sytui-host-node/src/encoder-frame-validation.ts",
    "packages/sytui-host-node/src/encoder-links.ts",
    "packages/sytui-host-node/test/encoder.test.ts",
  ]),
  modules: Object.freeze([
    "frame",
    "render-composition",
    "render-composition-input",
    "render-composition-input-cursor",
    "render-composition-input-offsets",
    "render-composition-input-viewport",
    "render-pipeline-spans",
    "encoder",
    "encoder-colors",
    "encoder-diff",
    "encoder-frame-validation",
    "encoder-links",
  ]),
  symbols: Object.freeze([
    // Cell/frame contracts and helpers.
    "composeCellFrame",
    "frameFromUnicode",
    "resolveContinuationHead",
    "resolveFrameCell",
    "CellFrameInput",
    "CellFrameLinkInput",
    "CellFrameSpanInput",
    "CellFrameStyleInput",
    "CellFrameCursorInput",
    "CellFramePaintRole",
    "FrameAttribute",
    "FrameCellLocation",
    "FrameCellResolution",
    "FrameContinuationResolution",
    // Composition, cursor, and screen helpers.
    "InputViewportSelection",
    "InputCursorSelection",
    "InputRenderedSpan",
    "InputDisplayOffsetMap",
    "deriveInputCursor",
    "renderInputText",
    "inputSelectionRange",
    "resolveInputCursorCoordinates",
    "createInputDisplayOffsetMap",
    "renderExplicitMultilineWindow",
    "inputLineOffsetAtColumn",
    "inputLineIndexAt",
    "collectStyles",
    "composeSceneSpans",
    "attachBackgroundHitOwners",
    // TypeScript diff/ANSI encoder contracts and implementation names.
    "encodeTerminalTransaction",
    "resolveEncoderProfile",
    "TerminalEncoderInput",
    "EncoderInputError",
    "EncoderErrorCode",
    "ResolvedEncoderProfile",
    "EncoderColorDepth",
    "FrameIndex",
    "FrameSpan",
    "encodeStyleBytes",
    "hasAnsiOutput",
    "sameCursor",
    "changedRuns",
    "FrameValidationIssue",
    "validateFrameCollections",
    "validateFrameText",
    "FrameLinkIndex",
    "hasBoundedFrameLinks",
    "indexFrameLinks",
    "toCellFrameStyleInput",
    // Names used by copied or dynamically loaded legacy byte producers.
    "TransactionByteWriter",
    "encodePlain",
    "encodeAnsi",
    "encodeFullAnsiRow",
    "encodeAnsiRun",
    "appendFrameSpan",
    "appendAnsiBlankRun",
    "appendSynchronizedOutputClose",
    "encodedLinkBytes",
    "createFrameIndex",
    "adaptNativeOutput",
    "adaptSgr",
  ]),
  // This is the current production file whose task-owned contract is terminal
  // output adaptation rather than native byte submission. It is checked as a
  // scope descriptor, not as a consumer exception.
  byteSources: Object.freeze(["packages/sytui/src/native-facade-output.ts"]),
});

// Descriptive compatibility export for local callers of the first guard
// version. It is the combined removal inventory, not a permitted-reference list.
export const REMOVED_ENGINE_PATHS = Object.freeze([
  ...REMOVAL_RULES.paths,
  ...TASK_156_REMOVAL_RULES.paths,
]);

const TEXT_FILE = /\.(?:cjs|css|d\.ts|js|json|mjs|md|mdx|map|rs|toml|ts|tsx|ya?ml)$/u;
const ARCHIVE_TEXT_FILE = /\.(?:cjs|css|d\.ts|js|json|mjs|md|mdx|map|toml|ts|tsx|ya?ml)$/u;
const GENERATED_OR_EXTERNAL_DIRECTORIES = new Set([
  ".agents",
  ".cache",
  ".codegraph",
  ".git",
  "coverage",
  "dist",
  "node_modules",
  "target",
]);
const PRIVATE_PROCESS_FILES = new Set(["AGENTS.md", "PLAN.md"]);
const REMOVAL_GUARD_PATH = "scripts/check-removal.mjs";
const LEGACY_EXEMPT_SOURCE_PATHS = new Set([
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
  "packages/sytui-core/test/layout-engine-removal.test.ts",
  "packages/sytui-core/test/public-import.test.mjs",
]);
const LEGACY_PENDING_PACKED_BASENAMES = new Set([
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
const TASK_156_EXEMPT_SOURCE_PATHS = new Set([
  ...LEGACY_EXEMPT_SOURCE_PATHS,
  "packages/sytui-core/test/style.test.ts",
  "packages/sytui-host-node/test/app.test.ts",
  "packages/sytui-host-node/test/host-node.test.ts",
  "packages/sytui-host-node/test/plain-floor.test.ts",
  "packages/sytui-host-node/test/terminal-factory.test.ts",
  "packages/sytui-jsx/src/scene.ts",
  "packages/sytui-testing/test/dirty-equivalence.test.ts",
]);
const LEGACY_BYTE_IDENTIFIERS = Object.freeze([
  "encodeTerminalTransaction",
  "encodeStyleBytes",
  "adaptNativeOutput",
  "adaptSgr",
  "TransactionByteWriter",
  "appendSynchronizedOutputClose",
  "encodedLinkBytes",
]);
const TERMINAL_BYTE_PATTERNS = Object.freeze([
  /(?:\\u001b|\\x1b|0x0*1b|\\u009b|\\x9b)/u,
  /String\.(?:fromCharCode|fromCodePoint)\(\s*(?:27|0x0*1b)\b/u,
  /(?:Uint8Array|Buffer)\.(?:from|of)\(\s*\[[\s\S]{0,512}?(?:27|0x0*1b)\b/u,
  /\b(?:adaptNativeOutput|adaptSgr|encodeStyleBytes|appendSynchronizedOutputClose)\b/u,
]);

function mergedRules(additionalRules = []) {
  const records = [TASK_156_REMOVAL_RULES, ...additionalRules];
  return {
    paths: uniqueStrings(records.flatMap((record) => record.paths ?? [])),
    modules: uniqueStrings(records.flatMap((record) => record.modules ?? [])),
    symbols: uniqueStrings(records.flatMap((record) => record.symbols ?? [])),
    byteSources: uniqueStrings(records.flatMap((record) => record.byteSources ?? [])),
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
      if (GENERATED_OR_EXTERNAL_DIRECTORIES.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(path);
      } else if (TEXT_FILE.test(entry.name) && !PRIVATE_PROCESS_FILES.has(entry.name)) {
        files.push(path);
      }
    }
  };
  visit(root);
  return files;
}

function readText(path) {
  const bytes = readFileSync(path);
  // Native artifacts and archives are not text inventory inputs. Avoid
  // interpreting an arbitrary binary as UTF-8 and reporting accidental names.
  if (bytes.includes(0)) return null;
  return bytes.toString("utf8");
}

function relativePath(root, path) {
  return relative(root, path).split(sep).join("/");
}

function moduleReferencePatterns(moduleName) {
  const escaped = moduleName.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
  const extension = "(?:\\.(?:d\\.ts|tsx?|m?js|cjs|map))?";
  return [
    // Relative, package, and explicit archive paths have a slash before the
    // module name. This avoids treating ordinary prose such as `frame` as a
    // module reference.
    new RegExp(`["'\\x60](?:\\.{0,2}/|[^"'\\x60\\s()]+/)${escaped}${extension}["'\\x60]`, "u"),
    // Bare specifiers are only meaningful in module-loading contexts.
    new RegExp(
      `(?:\\b(?:import|require(?:\\.resolve)?|createRequire)\\s*\\(\\s*|\\b(?:from|export\\s+[^;]*?from)\\s*)["'\\x60]${escaped}${extension}["'\\x60]`,
      "u",
    ),
    // URL/path based loaders are also dynamic module references even though
    // they do not use a direct import declaration.
    new RegExp(
      `\\b(?:new\\s+URL|import\\.meta\\.resolve)\\s*\\(\\s*["'\\x60]${escaped}${extension}["'\\x60]`,
      "u",
    ),
  ];
}

function pathReferencePattern(path) {
  const escaped = path.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
  return new RegExp(`(?:^|[\\s"'\\x60])${escaped}(?=$|[\\s"'\\x60])`, "u");
}

function sourceViolations(relativePathValue, text, rules) {
  const violations = [];
  for (const path of rules.paths) {
    if (pathReferencePattern(path).test(text)) violations.push(`removed path ${path}`);
  }
  for (const moduleName of rules.modules) {
    if (moduleReferencePatterns(moduleName).some((pattern) => pattern.test(text))) {
      violations.push(`removed module ${moduleName}`);
    }
  }
  for (const symbol of rules.symbols) {
    const escaped = symbol.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
    if (new RegExp(`\\b${escaped}\\b`, "u").test(text)) {
      violations.push(`removed symbol ${symbol}`);
    }
  }
  if (rules.byteSources.includes(relativePathValue)) {
    for (const pattern of TERMINAL_BYTE_PATTERNS) {
      if (pattern.test(text)) violations.push("task-owned terminal byte producer");
    }
  }
  for (const identifier of LEGACY_BYTE_IDENTIFIERS) {
    const escaped = identifier.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
    if (new RegExp(`\\b${escaped}\\b`, "u").test(text) && !rules.symbols.includes(identifier)) {
      violations.push(`legacy byte producer ${identifier}`);
    }
  }
  return [...new Set(violations)];
}

function legacyModuleReferencePatterns(moduleName, allowRelative) {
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

function legacySourceViolations(path, text) {
  const violations = [];
  for (const removedPath of REMOVAL_RULES.paths) {
    if (
      new RegExp(
        `(?:^|[\\s'\\x22\\x60])${escapeRegExp(removedPath)}(?=$|[\\s'\\x22\\x60])`,
        "u",
      ).test(text)
    ) {
      violations.push(`removed path ${removedPath}`);
    }
  }
  for (const moduleName of REMOVAL_RULES.modules) {
    const allowRelative = path.includes("packages/sytui-core/") || path === "@sytui/core";
    if (legacyModuleReferencePatterns(moduleName, allowRelative).some((pattern) => pattern.test(text))) {
      violations.push(`removed module ${moduleName}`);
    }
  }
  for (const symbol of REMOVAL_RULES.symbols) {
    if (new RegExp(`\\b${escapeRegExp(symbol)}\\b`, "u").test(text)) {
      violations.push(`removed symbol ${symbol}`);
    }
  }
  return [...new Set(violations)];
}

function assertLegacyRepositoryRemoval(root) {
  for (const path of REMOVAL_RULES.paths) {
    if (existsSync(join(root, path))) throw new Error(`removed engine path exists: ${path}`);
  }
  const violations = [];
  for (const path of sourceFiles(root)) {
    const relativeValue = relativePath(root, path);
    if (relativeValue === REMOVAL_GUARD_PATH || LEGACY_EXEMPT_SOURCE_PATHS.has(relativeValue)) {
      continue;
    }
    const text = readText(path);
    if (text === null) continue;
    for (const violation of legacySourceViolations(relativeValue, text)) {
      violations.push(`${relativeValue}: ${violation}`);
    }
  }
  if (violations.length > 0) {
    throw new Error(
      `repository removal inventory contains retired layout/text references:\n${violations
        .toSorted()
        .map((value) => `- ${value}`)
        .join("\\n")}`,
    );
  }
}

function assertLegacyPackedRemoval(name, files, contents) {
  const moduleNames = REMOVAL_RULES.paths
    .filter((path) => path.includes("/src/"))
    .map((path) => basename(path).replace(/\\.tsx?$/u, ""));
  for (const path of files) {
    const fileName = basename(path);
    const stem = fileName.replace(/\\.(?:d\\.ts|tsx?|m?js|cjs|map)$/u, "");
    const segments = path.split(/[\\\\/]/u);
    if (moduleNames.includes(stem) && !LEGACY_PENDING_PACKED_BASENAMES.has(stem)) {
      throw new Error(`packed ${name} includes a removed engine module: ${path}`);
    }
    if (
      segments.some(
        (segment) => moduleNames.includes(segment) && !LEGACY_PENDING_PACKED_BASENAMES.has(segment),
      )
    ) {
      throw new Error(`packed ${name} includes a removed engine module: ${path}`);
    }
  }
  const violations = [];
  if (contents instanceof Map) {
    for (const [path, value] of contents) {
      if (!ARCHIVE_TEXT_FILE.test(path) || typeof value !== "string") continue;
      const stem = basename(path).replace(/\\.(?:d\\.ts|tsx?|m?js|cjs|map)$/u, "");
      if (LEGACY_PENDING_PACKED_BASENAMES.has(stem)) continue;
      const sourcePath = name === "@sytui/core" ? "@sytui/core" : path;
      for (const violation of legacySourceViolations(sourcePath, value)) {
        violations.push(`${path}: ${violation}`);
      }
    }
  }
  if (violations.length > 0) {
    throw new Error(
      `packed ${name} contains retired layout/text references:\n${violations
        .toSorted()
        .map((value) => `- ${value}`)
        .join("\\n")}`,
    );
  }
}

function assertTextInventory(entries, rules, label) {
  const violations = [];
  for (const [path, text] of entries) {
    const found = sourceViolations(path, text, rules);
    for (const violation of found) violations.push(`${path}: ${violation}`);
  }
  if (violations.length > 0) {
    throw new Error(
      `${label} contains task-owned TypeScript engine residue:\n${violations
        .toSorted()
        .map((value) => `- ${value}`)
        .join("\n")}`,
    );
  }
}

export function assertRepositoryRemoval(root, additionalRules = []) {
  const repositoryRoot = resolve(root);
  assertLegacyRepositoryRemoval(repositoryRoot);
  const rules = mergedRules(additionalRules);
  const entries = [];
  for (const path of sourceFiles(repositoryRoot)) {
    const relativeValue = relativePath(repositoryRoot, path);
    if (
      relativeValue === REMOVAL_GUARD_PATH ||
      TASK_156_EXEMPT_SOURCE_PATHS.has(relativeValue)
    ) {
      continue;
    }
    const text = readText(path);
    if (text === null) continue;
    entries.push([relativeValue, text]);
  }
  for (const path of rules.paths) {
    if (existsSync(join(repositoryRoot, path))) {
      throw new Error(`removed engine path exists: ${path}`);
    }
  }
  assertTextInventory(entries, rules, "repository removal inventory");
}

function packedModuleNames(rules) {
  return uniqueStrings(
    rules.paths
      .filter((path) => path.includes("/src/"))
      .map((path) => basename(path).replace(/\.tsx?$/u, "")),
  );
}

function isPackedTextPath(path) {
  return ARCHIVE_TEXT_FILE.test(path);
}

export function assertPackedRemoval(name, files, contents = new Map(), additionalRules = []) {
  assertLegacyPackedRemoval(name, files, contents);
  const rules = mergedRules(additionalRules);
  const moduleNames = packedModuleNames(rules);
  for (const path of files) {
    const fileName = basename(path);
    if (
      moduleNames.some((moduleName) => {
        const escaped = moduleName.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
        return new RegExp(`^${escaped}(?:[-.]|$)`, "u").test(fileName);
      })
    ) {
      throw new Error(`packed ${name} includes a removed engine module: ${path}`);
    }
    const segments = path.split(/[\\/]/u);
    if (segments.some((segment) => moduleNames.includes(segment))) {
      throw new Error(`packed ${name} includes a removed engine module: ${path}`);
    }
  }
  const entries = [];
  if (contents instanceof Map) {
    for (const [path, value] of contents) {
      if (!isPackedTextPath(path) || typeof value !== "string") continue;
      if (TASK_156_EXEMPT_SOURCE_PATHS.has(path)) continue;
      entries.push([path, value]);
    }
  }
  assertTextInventory(entries, rules, `packed ${name}`);
}

function escapeRegExp(value) {
  return value.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assertRepositoryRemoval(resolve(import.meta.dirname, ".."));
    process.stdout.write("removed engine check passed\n");
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
