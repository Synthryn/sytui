#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  dynamicModuleReferenceNames,
  findBracedExpressionEnd,
  lexicalLegacyModuleReferenceNames,
  lexicalModuleReferenceNames,
  readIdentifier,
  scanLoaderCandidates,
  skipTrivia,
} from "./check-removal-dynamic.mjs";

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

/** Whole-scene JSX projection was replaced by semantic authoring plus native
 * reconciliation. Keep this inventory separate so the task boundary remains
 * visible while the guard combines all completed removal rules. */
export const TASK_157_REMOVAL_RULES = Object.freeze({
  paths: Object.freeze(["packages/sytui-jsx/src/scene.ts", "packages/sytui-jsx/src/render.ts"]),
  modules: Object.freeze(["scene", "render"]),
  symbols: Object.freeze([
    "projectElement",
    "projectElementWithMetadata",
    "ProjectedElement",
    "SceneProjectionOptions",
    "renderElement",
    "renderScene",
    "RenderedElement",
    "SceneRenderOptions",
    "SceneRenderResult",
    "renderCoreScene",
    "createSceneRenderCache",
    "defaultElementRenderCache",
    "renderSceneWithCache",
  ]),
  byteSources: Object.freeze([]),
});

// Descriptive compatibility export for local callers of the first guard
// version. It is the combined removal inventory, not a permitted-reference list.
export const REMOVED_ENGINE_PATHS = Object.freeze([
  ...REMOVAL_RULES.paths,
  ...TASK_156_REMOVAL_RULES.paths,
  ...TASK_157_REMOVAL_RULES.paths,
]);
export const REMOVED_PROJECTION_PATHS = TASK_157_REMOVAL_RULES.paths;

const TEXT_FILE = /\.(?:[cm]?(?:js|ts|jsx|tsx)|d\.[cm]?ts|css|json|map|md|mdx|rs|toml|ya?ml)$/u;
const ARCHIVE_TEXT_FILE =
  /\.(?:[cm]?(?:js|ts|jsx|tsx)|d\.[cm]?ts|css|json|map|md|mdx|toml|ya?ml)$/u;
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
const REMOVAL_ASSERTION_PATHS = new Set([
  "packages/sytui-core/test/layout-engine-removal.test.ts",
  "packages/sytui-core/test/public-import.test.mjs",
]);
const DIAGNOSTIC_CELL_WIDTH_PATH =
  /(?:^|\/)(?:packages\/sytui-testing\/src\/diagnostics-(?:capture|visual|visual-types)|package\/dist\/diagnostics-(?:capture|visual|visual-types))\.(?:[cm]?(?:js|ts)|d\.[cm]?ts|map)$/u;
const DIAGNOSTIC_CAPTURE_TEST_PATH = "packages/sytui-testing/test/diagnostics-capture.test.ts";
const DIAGNOSTIC_CELL_WIDTH_LINES = Object.freeze([
  /^\s*(?:readonly\s+)?cellWidth\??:\s*number\s*[,;]?\s*$/u,
  /^\s*["']cellWidth["'],?\s*$/u,
  /^\s*cellWidth:\s*number,\s*$/u,
  /^\s*const\s+(?:requestedCellWidth|cellWidth)\s*=.*\b(?:cellWidth|boundedOptionalInteger)\b.*$/u,
  /^\s*if\s*\(!cellWidth\.ok\b.*$/u,
  /^\s*cellWidth:\s*cellWidth\.value,\s*$/u,
  /^\s*function\s+(?:paintSpans|fillCell|fillGlyph)\b[^\n]*\bcellWidth\b[^\n]*$/u,
  /^\s*(?:spendCaptureWork|fillCell|fillGlyph|const\s+(?:x|endX|insetX|glyphWidth))\b[^\n]*\bcellWidth\b.*$/u,
]);
const DIAGNOSTIC_CAPTURE_TEST_CELL_WIDTH_LINES = Object.freeze([
  /^\s*\{\s*cellHeight:\s*\d+,\s*cellWidth:\s*\d+,\s*columns:\s*\d+,\s*rows:\s*\d+,\s*truncated:\s*(?:true|false)\s*\},?\s*$/u,
  /^\s*cellWidth:\s*dimensions\.cellWidth,\s*$/u,
]);
const PIXEL_SURFACE_CELL_WIDTH_SOURCE_PATH =
  /^packages\/(?:sytui-core\/src\/pixel-surface-(?:authority|types|validation)|sytui-host-node\/(?:src\/(?:native-pixel-surface-private|pixel-surface)|test\/pixel-surface(?:-native-artifact)?\.test))\.ts$/u;
const PACKED_PIXEL_SURFACE_CELL_WIDTH_PATHS = new Map([
  ["@sytui/core", /^package\/dist\/pixel-surface-(?:authority|types|validation)\.(?:js|d\.ts)$/u],
  [
    "@sytui/host-node",
    /^package\/dist\/(?:native-pixel-surface-private|pixel-surface)\.(?:js|d\.ts)$/u,
  ],
]);
const PIXEL_SURFACE_CELL_WIDTH_LINES = Object.freeze([
  /^\s*readonly\s+cellWidth:\s*number;?\s*$/u,
  /^\s*["']cellWidth["'],?\s*$/u,
  /^\s*const\s+cellWidth\s*=\s*geometryDimension\(value,\s*["']cellWidth["']\);?\s*$/u,
  /^\s*columns\s*\*\s*cellWidth\s*!==\s*windowWidth\s*(?:\|\|)?\s*$/u,
  /^\s*left\.cellWidth\s*===\s*right\.cellWidth\s*(?:&&)?\s*$/u,
  /^\s*cellWidth(?::\s*(?:\d+|request\.cellWidth))?,?\s*$/u,
  /^\s*\[["']geometry["'],\s*\{\s*cellWidth:\s*\d+,\s*windowWidth:\s*\d+\s*\}\],?\s*$/u,
]);
const CAPTURE_PROVENANCE_CELL_WIDTH_SOURCE_PATH =
  /^packages\/sytui-testing\/src\/capture-provenance\.ts$/u;
const CAPTURE_PROVENANCE_CELL_WIDTH_PACKED_PATH =
  /^package\/dist\/capture-provenance\.(?:js|d\.ts|js\.map|d\.ts\.map)$/u;
const CAPTURE_PROVENANCE_CELL_WIDTH_LINES = Object.freeze([
  /^\s*cellWidth:\s*number,\s*$/u,
  /^\s*const\s+width\s*=\s*readPositiveNumber\(cellWidth,\s*["']cellGeometry\.width["']\);\s*$/u,
  /^\s*(?:export\s+)?(?:declare\s+)?function\s+createSyntheticCaptureProvenance\b[^\n]*\bcellWidth\b[^\n]*$/u,
]);
const MODULE_DECLARATION_KEYWORD = /\b(?:import|export)\b/u;
const PACKED_MODULE_STEM_ALLOWLIST = new Map([
  // These names belong to retained semantic packages, not retired modules.
  // Keep each exception exact so copied engine modules still fail through the
  // inventory and symbol checks.
  ["@sytui/core", new Set(["render-artifacts", "render-state", "scene-admission"])],
  ["@sytui/ui", new Set(["layout", "layout-primitives"])],
  ["sytui", new Set(["render-root"])],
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
  const records = [TASK_156_REMOVAL_RULES, TASK_157_REMOVAL_RULES, ...additionalRules];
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

function gitOutput(root, args) {
  try {
    return execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (cause) {
    const stderr = cause?.stderr?.toString() ?? "";
    if (cause?.code === "ENOENT" || /not a git repository/iu.test(stderr)) return null;
    throw new Error(`cannot inspect removal inventory Git state: ${stderr.trim()}`, { cause });
  }
}

function gitSourceFiles(root) {
  const repositoryRoot = gitOutput(root, ["rev-parse", "--show-toplevel"]);
  if (repositoryRoot === null) return null;
  const normalizedRoot = realpathSync(root);
  if (realpathSync(repositoryRoot.trim()) !== normalizedRoot) return null;
  const output = gitOutput(root, [
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
  ]);
  if (output === null) return null;
  return output
    .split("\0")
    .filter((path) => path.length > 0)
    .map((path) => join(root, path));
}

function isSourceFilePath(root, path) {
  const relativeValue = relativePath(root, path);
  const segments = relativeValue.split("/");
  return (
    TEXT_FILE.test(basename(path)) &&
    !PRIVATE_PROCESS_FILES.has(basename(path)) &&
    !segments.some((segment) => GENERATED_OR_EXTERNAL_DIRECTORIES.has(segment)) &&
    !(segments[0] === ".worktrees")
  );
}

function recursiveSourceFiles(root) {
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
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`cannot inspect removal inventory symlink: ${relativePath(root, path)}`);
      }
      if (GENERATED_OR_EXTERNAL_DIRECTORIES.has(entry.name)) continue;
      if (directory === root && entry.name === ".worktrees" && entry.isDirectory()) continue;
      if (entry.isDirectory()) {
        visit(path);
      } else if (isSourceFilePath(root, path)) {
        files.push(path);
      }
    }
  };
  visit(root);
  return files;
}

function sourceFiles(root) {
  const files = gitSourceFiles(root);
  if (files !== null) {
    for (const path of files) {
      let metadata;
      try {
        metadata = lstatSync(path);
      } catch (cause) {
        throw new Error(`cannot inspect removal inventory path: ${relativePath(root, path)}`, {
          cause,
        });
      }
      if (metadata.isSymbolicLink()) {
        throw new Error(`cannot inspect removal inventory symlink: ${relativePath(root, path)}`);
      }
    }
    return files.filter((path) => isSourceFilePath(root, path));
  }
  return recursiveSourceFiles(root);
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

function lineAt(text, index) {
  const start = text.lastIndexOf("\n", index - 1) + 1;
  const end = text.indexOf("\n", index);
  return text.slice(start, end === -1 ? text.length : end);
}

function rangeContains(text, pattern, index) {
  const matcher = new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`);
  let match;
  while ((match = matcher.exec(text)) !== null) {
    if (index >= match.index && index < match.index + match[0].length) return true;
  }
  return false;
}

function namedModuleClauseOpening(text, keyword, end) {
  let position = skipTrivia(text, end);
  if (keyword === "export") {
    const type = readIdentifier(text, position);
    if (type?.name === "type") position = skipTrivia(text, type.end);
    return text[position] === "{" ? position : -1;
  }
  if (text[position] === "{") return position;
  let binding = readIdentifier(text, position);
  if (binding === null) return -1;
  position = skipTrivia(text, binding.end);
  if (binding.name === "type" && text[position] === "{") return position;
  if (binding.name === "type") {
    binding = readIdentifier(text, position);
    if (binding === null) return -1;
    position = skipTrivia(text, binding.end);
  }
  if (text[position] !== ",") return -1;
  position = skipTrivia(text, position + 1);
  return text[position] === "{" ? position : -1;
}

function namedModuleClauseRanges(text) {
  const scan = scanLoaderCandidates(text);
  if (scan.bounded) return null;
  const matcher = new RegExp(
    MODULE_DECLARATION_KEYWORD.source,
    `${MODULE_DECLARATION_KEYWORD.flags}g`,
  );
  const ranges = [];
  let match;
  while ((match = matcher.exec(text)) !== null) {
    if (scan.executableMask[match.index] !== 1) continue;
    const opening = namedModuleClauseOpening(text, match[0], matcher.lastIndex);
    if (opening < 0) continue;
    const closing = findBracedExpressionEnd(text, opening + 1, text.length, 0);
    ranges.push([opening, closing < 0 ? text.length : closing]);
    if (closing < 0) break;
    matcher.lastIndex = closing + 1;
  }
  return ranges;
}

function isRemovalAssertionReference(path, text, index) {
  const normalizedPath = path.replaceAll("\\", "/");
  if (!REMOVAL_ASSERTION_PATHS.has(normalizedPath)) return false;
  const allowances =
    normalizedPath === "packages/sytui-core/test/layout-engine-removal.test.ts"
      ? [
          /const REMOVED_EXPORTS = Object\.freeze\(\[[\s\S]*?\]\s*as const\s*\);/u,
          /expect\(seam\)\.not\.toMatch\([\s\S]*?\/u\s*,?\s*\);/u,
        ]
      : [/const REMOVED_ENGINE_EXPORTS = Object\.freeze\(\[[\s\S]*?\]\s*(?:as const\s*)?\);/u];
  return allowances.some((pattern) => rangeContains(text, pattern, index));
}

function isDiagnosticCellWidthReference(path, text, index) {
  const normalizedPath = path.replaceAll("\\", "/");
  const isCaptureTest = normalizedPath === DIAGNOSTIC_CAPTURE_TEST_PATH;
  if (!isCaptureTest && !DIAGNOSTIC_CELL_WIDTH_PATH.test(normalizedPath)) return false;
  if (isCaptureTest) {
    return DIAGNOSTIC_CAPTURE_TEST_CELL_WIDTH_LINES.some((pattern) =>
      pattern.test(lineAt(text, index)),
    );
  }
  const line = lineAt(text, index);
  if (/\b(?:import|export|from|require|createRequire|new\s+URL|resolve)\b/u.test(line)) {
    return false;
  }
  return DIAGNOSTIC_CELL_WIDTH_LINES.some((pattern) => pattern.test(line));
}

function isPixelSurfaceCellWidthPath(path) {
  const normalizedPath = path.replaceAll("\\", "/");
  return (
    PIXEL_SURFACE_CELL_WIDTH_SOURCE_PATH.test(normalizedPath) ||
    [...PACKED_PIXEL_SURFACE_CELL_WIDTH_PATHS.values()].some((pattern) =>
      pattern.test(normalizedPath),
    )
  );
}

function isPixelSurfaceCellWidthReference(path, text, index) {
  if (!isPixelSurfaceCellWidthPath(path)) return false;
  const line = lineAt(text, index);
  if (/\b(?:import|export|from|require|createRequire|new\s+URL|resolve)\b/u.test(line)) {
    return false;
  }
  return PIXEL_SURFACE_CELL_WIDTH_LINES.some((pattern) => pattern.test(line));
}

function isCaptureProvenanceSourceMap(text) {
  try {
    const value = JSON.parse(text);
    return (
      value !== null &&
      typeof value === "object" &&
      Array.isArray(value.sources) &&
      value.sources.some(
        (source) =>
          typeof source === "string" &&
          /(?:^|\/)capture-provenance\.ts$/u.test(source.replaceAll("\\", "/")),
      )
    );
  } catch {
    return false;
  }
}

function isCaptureProvenanceCellWidthReference(path, text, index) {
  const normalizedPath = path.replaceAll("\\", "/");
  if (CAPTURE_PROVENANCE_CELL_WIDTH_SOURCE_PATH.test(normalizedPath)) {
    return CAPTURE_PROVENANCE_CELL_WIDTH_LINES.some((pattern) => pattern.test(lineAt(text, index)));
  }
  if (!CAPTURE_PROVENANCE_CELL_WIDTH_PACKED_PATH.test(normalizedPath)) return false;
  if (normalizedPath.endsWith(".map")) return isCaptureProvenanceSourceMap(text);
  return CAPTURE_PROVENANCE_CELL_WIDTH_LINES.some((pattern) => pattern.test(lineAt(text, index)));
}

function packedLegacySourcePath(name, path) {
  if (PACKED_PIXEL_SURFACE_CELL_WIDTH_PATHS.get(name)?.test(path) === true) return path;
  if (name === "@sytui/core" || isPixelSurfaceCellWidthPath(path)) return name;
  return path;
}

function hasUnallowedSymbol(path, text, symbol) {
  const pattern = new RegExp(`\\b${escapeRegExp(symbol)}\\b`, "gu");
  let namedModuleClauses;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (isRemovalAssertionReference(path, text, match.index)) continue;
    if (symbol === "cellWidth") {
      if (namedModuleClauses === undefined) namedModuleClauses = namedModuleClauseRanges(text);
      if (
        namedModuleClauses !== null &&
        !namedModuleClauses.some(([start, end]) => match.index > start && match.index < end) &&
        (isDiagnosticCellWidthReference(path, text, match.index) ||
          isPixelSurfaceCellWidthReference(path, text, match.index) ||
          isCaptureProvenanceCellWidthReference(path, text, match.index))
      ) {
        continue;
      }
    }
    return true;
  }
  return false;
}

function pathReferencePattern(path) {
  const escaped = path.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
  return new RegExp(`(?:^|[\\s"'\\x60])${escaped}(?=$|[\\s"'\\x60])`, "u");
}

function hasUnallowedPathReference(text, removedPath) {
  const pattern = pathReferencePattern(removedPath);
  return pattern.test(text);
}

function sourceViolations(relativePathValue, text, rules) {
  const violations = [];
  const dynamicModules = dynamicModuleReferenceNames(text, rules.modules);
  const lexicalModules = lexicalModuleReferenceNames(text, rules.modules);
  for (const path of rules.paths) {
    if (hasUnallowedPathReference(text, path)) {
      violations.push(`removed path ${path}`);
    }
  }
  for (const moduleName of rules.modules) {
    if (dynamicModules.has(moduleName) || lexicalModules.has(moduleName)) {
      violations.push(`removed module ${moduleName}`);
    }
  }
  for (const symbol of rules.symbols) {
    if (hasUnallowedSymbol(relativePathValue, text, symbol)) {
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

function legacySourceViolations(path, text, options = {}) {
  const violations = [];
  const allowRelative =
    options.allowRelative === true ||
    path.includes("packages/sytui-core/") ||
    path === "@sytui/core";
  const dynamicModules = dynamicModuleReferenceNames(text, REMOVAL_RULES.modules, {
    allowRelative,
    legacyOnly: true,
  });
  const lexicalModules = lexicalLegacyModuleReferenceNames(
    text,
    REMOVAL_RULES.modules,
    allowRelative,
  );
  for (const removedPath of REMOVAL_RULES.paths) {
    if (hasUnallowedPathReference(text, removedPath)) {
      violations.push(`removed path ${removedPath}`);
    }
  }
  for (const moduleName of REMOVAL_RULES.modules) {
    if (dynamicModules.has(moduleName) || lexicalModules.has(moduleName)) {
      violations.push(`removed module ${moduleName}`);
    }
  }
  for (const symbol of REMOVAL_RULES.symbols) {
    if (hasUnallowedSymbol(path, text, symbol)) {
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
    if (relativeValue === REMOVAL_GUARD_PATH) continue;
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
    .map((path) => packedModuleStem(basename(path)));
  for (const path of files) {
    const fileName = basename(path);
    const stem = packedModuleStem(fileName);
    const segments = path.split(/[\\/]/u);
    const allowedStem = PACKED_MODULE_STEM_ALLOWLIST.get(name)?.has(stem) === true;
    if (!allowedStem && moduleNames.includes(stem)) {
      throw new Error(`packed ${name} includes a removed engine module: ${path}`);
    }
    if (segments.some((segment) => moduleNames.includes(segment))) {
      throw new Error(`packed ${name} includes a removed engine module: ${path}`);
    }
  }
  const violations = [];
  if (contents instanceof Map) {
    for (const [path, value] of contents) {
      if (!ARCHIVE_TEXT_FILE.test(path) || typeof value !== "string") continue;
      const sourcePath = packedLegacySourcePath(name, path);
      for (const violation of legacySourceViolations(sourcePath, value, {
        allowRelative: name === "@sytui/core",
      })) {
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
    if (relativeValue === REMOVAL_GUARD_PATH) continue;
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
    const stem = packedModuleStem(fileName);
    const allowedStem = PACKED_MODULE_STEM_ALLOWLIST.get(name)?.has(stem) === true;
    if (
      !allowedStem &&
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
      entries.push([path, value]);
    }
  }
  assertTextInventory(entries, rules, `packed ${name}`);
}

function packedModuleStem(fileName) {
  return fileName.replace(/(?:\.(?:d\.[cm]?ts|[cm]?(?:js|ts|jsx|tsx)|map))+$/u, "");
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
