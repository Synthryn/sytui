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
const MODULE_EXTENSION = "(?:(?:\\.(?:d\\.[cm]?ts|[cm]?(?:js|ts|jsx|tsx)|map))*)";
const MODULE_QUERY_HASH_SUFFIX = "(?:[?#][^\"'\\x60\\s()]*)?";
// Keep the literal-only loader grammar bounded; unknown arguments are handled conservatively.
const MAX_DYNAMIC_LOADER_EXPRESSIONS = 512;
const MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH = 4_096;
const MAX_DYNAMIC_EXPRESSION_DEPTH = 16;
const MAX_DYNAMIC_EXPRESSION_OPERATIONS = 16_384;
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
  if (!DIAGNOSTIC_CELL_WIDTH_PATH.test(path.replaceAll("\\", "/"))) return false;
  const line = lineAt(text, index);
  if (/\b(?:import|export|from|require|createRequire|new\s+URL|resolve)\b/u.test(line)) {
    return false;
  }
  return DIAGNOSTIC_CELL_WIDTH_LINES.some((pattern) => pattern.test(line));
}

function hasUnallowedSymbol(path, text, symbol) {
  const pattern = new RegExp(`\\b${escapeRegExp(symbol)}\\b`, "gu");
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (!isRemovalAssertionReference(path, text, match.index)) {
      if (!(symbol === "cellWidth" && isDiagnosticCellWidthReference(path, text, match.index))) {
        return true;
      }
    }
  }
  return false;
}

function moduleReferencePatterns(moduleName) {
  const escaped = moduleName.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
  const extension = MODULE_EXTENSION;
  const loader =
    "(?:\\bimport\\s*(?:\\(\\s*)?|\\brequire(?:\\.resolve)?\\s*\\(\\s*|\\bcreateRequire\\s*\\(\\s*|\\b(?:from|export\\s+[^;]*?from)\\s*)";
  return [
    // Module-looking paths are only meaningful when used by a loader. Keeping
    // the loader prefix here avoids treating inventory and documentation paths
    // as imports.
    new RegExp(
      `${loader}["'\\x60](?:\\.{0,2}/|[^"'\\x60\\s()]+/)${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}["'\\x60]`,
      "u",
    ),
    // Bare specifiers are only meaningful in module-loading contexts.
    new RegExp(`${loader}["'\\x60]${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}["'\\x60]`, "u"),
    // URL/path based loaders are also dynamic module references even though
    // they do not use a direct import declaration.
    new RegExp(
      `\\b(?:new\\s+URL|import\\.meta\\.resolve)\\s*\\(\\s*["'\\x60](?:\\.{0,2}/|[^"'\\x60\\s()]+/)?${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}["'\\x60]`,
      "u",
    ),
  ];
}

function legacyModuleReferencePatterns(moduleName, allowRelative) {
  const escaped = escapeRegExp(moduleName);
  const extension = MODULE_EXTENSION;
  const loader =
    "(?:\\bimport\\s*(?:\\(\\s*)?|\\brequire(?:\\.resolve)?\\s*\\(\\s*|\\bcreateRequire\\s*\\(\\s*|\\b(?:from|export\\s+[^;]*?from)\\s*)";
  const patterns = [
    new RegExp(
      `${loader}['\\x22\\x60](?:@sytui/core/|(?:\\.{0,2}/)+sytui-core/src/)${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}['\\x22\\x60]`,
      "u",
    ),
    new RegExp(
      `\\b(?:new\\s+URL|import\\.meta\\.resolve)\\s*\\(\\s*['\\x22\\x60](?:@sytui/core/|(?:\\.{0,2}/)+sytui-core/src/)${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}['\\x22\\x60]`,
      "u",
    ),
  ];
  if (allowRelative) {
    patterns.push(
      new RegExp(
        `${loader}['\\x22\\x60]\\.{1,2}/${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}['\\x22\\x60]`,
        "u",
      ),
      new RegExp(
        `${loader}['\\x22\\x60](?:\\.{1,2}/)+(?:src/)?${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}['\\x22\\x60]`,
        "u",
      ),
      new RegExp(
        `\\b(?:new\\s+URL|import\\.meta\\.resolve)\\s*\\(\\s*['\\x22\\x60](?:\\.{1,2}/)+${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}['\\x22\\x60]`,
        "u",
      ),
    );
  }
  return patterns;
}

function isIdentifierStart(value) {
  if (value === undefined) return false;
  const code = value.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || value === "_" || value === "$"
  );
}

function isIdentifierPart(value) {
  return isIdentifierStart(value) || (value !== undefined && value >= "0" && value <= "9");
}

function isWhitespace(value) {
  return value !== undefined && /\s/u.test(value);
}

function readIdentifier(text, start, limit = text.length) {
  if (!isIdentifierStart(text[start])) return null;
  let end = start + 1;
  while (end < limit && isIdentifierPart(text[end])) end += 1;
  return { name: text.slice(start, end), end };
}

function skipComment(text, start, limit = text.length) {
  if (text[start] !== "/") return start;
  if (text[start + 1] === "/") {
    let end = start + 2;
    while (end < limit && text[end] !== "\n" && text[end] !== "\r") end += 1;
    return end;
  }
  if (text[start + 1] !== "*") return start;
  let end = start + 2;
  while (end + 1 < limit) {
    if (text[end] === "*" && text[end + 1] === "/") return end + 2;
    end += 1;
  }
  return -1;
}

function skipQuotedLiteral(text, start, limit = text.length) {
  const quote = text[start];
  let end = start + 1;
  while (end < limit) {
    const character = text[end];
    if (character === "\\") {
      end += 1;
      if (end >= limit) return -1;
      if (text[end] === "\r" && text[end + 1] === "\n") end += 1;
      end += 1;
      continue;
    }
    if (character === quote) return end + 1;
    if (character === "\n" || character === "\r") return -1;
    end += 1;
  }
  return -1;
}

function findBracedExpressionEnd(text, start, limit, depth) {
  if (depth > MAX_DYNAMIC_EXPRESSION_DEPTH) return -1;
  let braces = 0;
  let position = start;
  while (position < limit) {
    const character = text[position];
    if (character === '"' || character === "'") {
      const end = skipQuotedLiteral(text, position, limit);
      if (end < 0) return -1;
      position = end;
      continue;
    }
    if (character === "`") {
      const end = skipTemplateLiteral(text, position, limit, depth + 1);
      if (end < 0) return -1;
      position = end;
      continue;
    }
    if (character === "/" && (text[position + 1] === "/" || text[position + 1] === "*")) {
      const end = skipComment(text, position, limit);
      if (end < 0) return -1;
      position = end;
      continue;
    }
    if (character === "{") {
      braces += 1;
    } else if (character === "}") {
      if (braces === 0) return position;
      braces -= 1;
    }
    position += 1;
  }
  return -1;
}

function skipTemplateLiteral(text, start, limit = text.length, depth = 0) {
  if (depth > MAX_DYNAMIC_EXPRESSION_DEPTH) return -1;
  let position = start + 1;
  while (position < limit) {
    const character = text[position];
    if (character === "\\") {
      position += 1;
      if (position >= limit) return -1;
      if (text[position] === "\r" && text[position + 1] === "\n") position += 1;
      position += 1;
      continue;
    }
    if (character === "`") return position + 1;
    if (character === "$" && text[position + 1] === "{") {
      const end = findBracedExpressionEnd(text, position + 2, limit, depth + 1);
      if (end < 0) return -1;
      position = end + 1;
      continue;
    }
    position += 1;
  }
  return -1;
}

function skipTrivia(text, start, limit = text.length) {
  let position = start;
  while (position < limit) {
    if (isWhitespace(text[position])) {
      position += 1;
      continue;
    }
    if (text[position] !== "/" || (text[position + 1] !== "/" && text[position + 1] !== "*")) {
      break;
    }
    const end = skipComment(text, position, limit);
    if (end < 0) return limit;
    position = end;
  }
  return position;
}

function callArgumentBounds(text, openParenthesis) {
  const argumentStart = skipTrivia(text, openParenthesis + 1);
  if (argumentStart >= text.length || text[argumentStart] === ")") {
    return { argumentStart, argumentEnd: argumentStart, complete: true, oversized: false };
  }
  const scanLimit = Math.min(text.length, argumentStart + MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH + 1);
  let depth = 0;
  let position = argumentStart;
  while (position < scanLimit) {
    const character = text[position];
    if (character === '"' || character === "'") {
      const end = skipQuotedLiteral(text, position, scanLimit);
      if (end < 0) {
        return {
          argumentStart,
          argumentEnd: scanLimit,
          complete: false,
          oversized: scanLimit < text.length,
        };
      }
      position = end;
      continue;
    }
    if (character === "`") {
      const end = skipTemplateLiteral(text, position, scanLimit);
      if (end < 0) {
        return {
          argumentStart,
          argumentEnd: scanLimit,
          complete: false,
          oversized: scanLimit < text.length,
        };
      }
      position = end;
      continue;
    }
    if (character === "/" && (text[position + 1] === "/" || text[position + 1] === "*")) {
      const end = skipComment(text, position, scanLimit);
      if (end < 0) {
        return {
          argumentStart,
          argumentEnd: scanLimit,
          complete: false,
          oversized: scanLimit < text.length,
        };
      }
      position = end;
      continue;
    }
    if (character === "(" || character === "[" || character === "{") {
      depth += 1;
    } else if (character === ")") {
      if (depth === 0) {
        return { argumentStart, argumentEnd: position, complete: true, oversized: false };
      }
      depth -= 1;
    } else if (character === "]" || character === "}") {
      if (depth > 0) depth -= 1;
    } else if (character === "," && depth === 0) {
      return { argumentStart, argumentEnd: position, complete: true, oversized: false };
    }
    position += 1;
  }
  return {
    argumentStart,
    argumentEnd: scanLimit,
    complete: false,
    oversized: scanLimit < text.length,
  };
}

function loaderCandidate(text, openParenthesis, kind) {
  const bounds = callArgumentBounds(text, openParenthesis);
  return {
    ...bounds,
    kind,
    argument: text.slice(bounds.argumentStart, bounds.argumentEnd),
  };
}

function propertyName(text, start) {
  let position = skipTrivia(text, start);
  if (text[position] !== ".") return null;
  position = skipTrivia(text, position + 1);
  const identifier = readIdentifier(text, position);
  return identifier === null ? null : { ...identifier, start: position };
}

function loaderCandidateAt(text, identifier, start, end) {
  let position = skipTrivia(text, end);
  if (identifier === "import") {
    if (text[position] === "(") return loaderCandidate(text, position, "import");
    const meta = propertyName(text, position);
    if (meta?.name !== "meta") return null;
    const resolvedProperty = propertyName(text, meta.end);
    if (resolvedProperty?.name !== "resolve") return null;
    position = skipTrivia(text, resolvedProperty.end);
    return text[position] === "(" ? loaderCandidate(text, position, "import.meta.resolve") : null;
  }
  if (identifier === "require") {
    if (text[position] === "(") return loaderCandidate(text, position, "require");
    const resolvedProperty = propertyName(text, position);
    if (resolvedProperty?.name !== "resolve") return null;
    position = skipTrivia(text, resolvedProperty.end);
    return text[position] === "(" ? loaderCandidate(text, position, "require.resolve") : null;
  }
  if (identifier === "createRequire") {
    return text[position] === "(" ? loaderCandidate(text, position, "createRequire") : null;
  }
  if (identifier !== "new") return null;
  const constructor = readIdentifier(text, position);
  if (constructor?.name !== "URL") return null;
  position = skipTrivia(text, constructor.end);
  return text[position] === "(" ? loaderCandidate(text, position, "new URL") : null;
}

function staticBindingEnd(text, start) {
  const limit = Math.min(text.length, start + MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH + 1);
  for (let position = start; position < limit; position += 1)
    if (";\n\r".includes(text[position])) return position;
  return limit;
}

function staticBindingAt(text, start, bindings) {
  const nameStart = skipTrivia(text, start);
  const identifier = readIdentifier(text, nameStart);
  if (identifier === null) return null;
  const equals = skipTrivia(text, identifier.end);
  if (text[equals] !== "=") return null;
  const valueStart = equals + 1;
  const valueEnd = staticBindingEnd(text, valueStart);
  const value = evaluateStaticString(text, valueStart, valueEnd, bindings, { operations: 0 });
  return value === null ? null : { name: identifier.name, value };
}

function scanLoaderCandidates(text) {
  const candidates = [];
  const bindings = new Map();
  let position = 0;
  while (position < text.length) {
    const character = text[position];
    if (character === '"' || character === "'") {
      const end = skipQuotedLiteral(text, position);
      position = end < 0 ? text.length : end;
      continue;
    }
    if (character === "`") {
      const end = skipTemplateLiteral(text, position);
      position = end < 0 ? text.length : end;
      continue;
    }
    if (character === "/" && (text[position + 1] === "/" || text[position + 1] === "*")) {
      const end = skipComment(text, position);
      position = end < 0 ? text.length : end;
      continue;
    }
    const identifier = readIdentifier(text, position);
    if (identifier === null) {
      position += 1;
      continue;
    }
    if (identifier.name === "const") {
      const binding = staticBindingAt(text, identifier.end, bindings);
      if (binding !== null) bindings.set(binding.name, binding.value);
    }
    const candidate = loaderCandidateAt(text, identifier.name, position, identifier.end);
    if (candidate !== null) {
      candidates.push(candidate);
      if (candidates.length >= MAX_DYNAMIC_LOADER_EXPRESSIONS) break;
    }
    position = identifier.end;
  }
  return { candidates, bindings };
}

function hexDigit(value) {
  if (value === undefined) return -1;
  const code = value.charCodeAt(0);
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

function simpleEscape(value) {
  switch (value) {
    case "b":
      return "\b";
    case "f":
      return "\f";
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "\t";
    case "v":
      return "\v";
    case "0":
      return "\0";
    case "\\":
      return "\\";
    case "'":
      return "'";
    case '"':
      return '"';
    case "`":
      return "`";
    default:
      return null;
  }
}

function readEscapeSequence(text, slash, limit) {
  let position = slash + 1;
  if (position >= limit) return null;
  const escaped = text[position];
  const simple = simpleEscape(escaped);
  if (simple !== null) return { value: simple, end: position + 1 };
  if (escaped === "\n") return { value: "", end: position + 1 };
  if (escaped === "\r") {
    return { value: "", end: position + (text[position + 1] === "\n" ? 2 : 1) };
  }
  if (escaped === "x") {
    const first = hexDigit(text[position + 1]);
    const second = hexDigit(text[position + 2]);
    return first < 0 || second < 0
      ? null
      : { value: String.fromCharCode(first * 16 + second), end: position + 3 };
  }
  if (escaped !== "u") return null;
  let codePoint = 0;
  if (text[position + 1] === "{") {
    let end = position + 2;
    while (end < limit && text[end] !== "}") {
      const digit = hexDigit(text[end]);
      if (digit < 0 || end - (position + 2) >= 6) return null;
      codePoint = codePoint * 16 + digit;
      end += 1;
    }
    if (text[end] !== "}" || end === position + 2 || codePoint > 0x10ffff) return null;
    return { value: String.fromCodePoint(codePoint), end: end + 1 };
  }
  for (let offset = 1; offset <= 4; offset += 1) {
    const digit = hexDigit(text[position + offset]);
    if (digit < 0) return null;
    codePoint = codePoint * 16 + digit;
  }
  return { value: String.fromCharCode(codePoint), end: position + 5 };
}

function readStringLiteral(text, start, limit) {
  const quote = text[start];
  let position = start + 1;
  let value = "";
  while (position < limit) {
    const character = text[position];
    if (character === quote) return { value, end: position + 1 };
    if (character === "\n" || character === "\r") return null;
    if (character !== "\\") {
      value += character;
      if (value.length > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH) return null;
      position += 1;
      continue;
    }
    const escaped = readEscapeSequence(text, position, limit);
    if (escaped === null) return null;
    value += escaped.value;
    position = escaped.end;
    if (value.length > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH) return null;
  }
  return null;
}

function evaluateStaticString(text, start, end, bindings, state, depth = 0) {
  if (depth > MAX_DYNAMIC_EXPRESSION_DEPTH) return null;
  let position = start;

  const operation = () => {
    state.operations += 1;
    return state.operations <= MAX_DYNAMIC_EXPRESSION_OPERATIONS;
  };

  const parseExpression = () => {
    if (!operation()) return null;
    let result = parsePrimary();
    if (result === null) return null;
    while (true) {
      position = skipTrivia(text, position, end);
      if (text[position] !== "+") return result;
      position += 1;
      const right = parsePrimary();
      if (right === null) return null;
      result += right;
      if (result.length > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH) return null;
    }
  };

  const parseTemplate = () => {
    position += 1;
    let result = "";
    while (position < end) {
      if (!operation()) return null;
      const character = text[position];
      if (character === "`") {
        position += 1;
        return result;
      }
      if (character === "\\") {
        const escaped = readEscapeSequence(text, position, end);
        if (escaped === null) return null;
        result += escaped.value;
        position = escaped.end;
        if (result.length > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH) return null;
        continue;
      }
      if (character === "$" && text[position + 1] === "{") {
        const substitutionEnd = findBracedExpressionEnd(text, position + 2, end, depth + 1);
        if (substitutionEnd < 0) return null;
        const substitution = evaluateStaticString(
          text,
          position + 2,
          substitutionEnd,
          bindings,
          state,
          depth + 1,
        );
        if (substitution === null) return null;
        result += substitution;
        if (result.length > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH) return null;
        position = substitutionEnd + 1;
        continue;
      }
      result += character;
      if (result.length > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH) return null;
      position += 1;
    }
    return null;
  };

  const parsePrimary = () => {
    position = skipTrivia(text, position, end);
    const character = text[position];
    if (character === '"' || character === "'") {
      const literal = readStringLiteral(text, position, end);
      if (literal === null) return null;
      position = literal.end;
      return literal.value;
    }
    if (character === "`") return parseTemplate();
    if (character === "(") {
      position += 1;
      const value = parseExpression();
      position = skipTrivia(text, position, end);
      if (text[position] !== ")") return null;
      position += 1;
      return value;
    }
    const identifier = readIdentifier(text, position, end);
    if (identifier === null) return null;
    position = identifier.end;
    return bindings.get(identifier.name) ?? null;
  };

  const result = parseExpression();
  position = skipTrivia(text, position, end);
  return result !== null && position === end ? result : null;
}

function moduleSpecifierName(specifier, moduleNames) {
  const withoutQuery = specifier.split(/[?#]/u, 1)[0] ?? "";
  const slash = withoutQuery.lastIndexOf("/");
  const fileName = withoutQuery.slice(slash + 1);
  for (const moduleName of moduleNames) {
    if (fileName === moduleName) return moduleName;
    if (!fileName.startsWith(moduleName)) continue;
    const extension = fileName.slice(moduleName.length);
    if (extension.length === 0) return moduleName;
    let position = 0;
    while (position < extension.length) {
      const suffix = extension.slice(position);
      const match = [
        ".d.mts",
        ".d.cts",
        ".d.ts",
        ".mjs",
        ".cjs",
        ".mts",
        ".cts",
        ".jsx",
        ".tsx",
        ".js",
        ".ts",
        ".map",
      ].find((candidate) => suffix.startsWith(candidate));
      if (match === undefined) break;
      position += match.length;
    }
    if (position === extension.length) return moduleName;
  }
  return null;
}

function legacySpecifierAllowed(specifier, allowRelative) {
  const normalized = specifier.replaceAll("\\", "/");
  return (
    normalized.startsWith("@sytui/core/") ||
    (allowRelative && (normalized.startsWith("./") || normalized.startsWith("../")))
  );
}

function legacySpecifierHintAllowed(specifier, allowRelative) {
  const normalized = specifier.replaceAll("\\", "/");
  return (
    normalized.includes("@sytui/core/") ||
    (allowRelative && (normalized.includes("./") || normalized.includes("../")))
  );
}

function hasModuleStemHint(text, moduleName) {
  let position = 0;
  while ((position = text.indexOf(moduleName, position)) >= 0) {
    const before = text[position - 1];
    const after = text[position + moduleName.length];
    if (!isIdentifierPart(before) && !isIdentifierPart(after)) return true;
    if (!isIdentifierPart(before)) {
      const suffix = text.slice(position + moduleName.length);
      if (/^(?:Module|Path|Name|Stem)\b/u.test(suffix)) return true;
    }
    position += moduleName.length;
  }
  return false;
}

function dynamicModuleReferenceNames(text, moduleNames, options = {}) {
  if (moduleNames.length === 0) return new Set();
  const legacyOnly = options.legacyOnly === true;
  const allowRelative = options.allowRelative === true;
  const references = new Set();
  const scan = scanLoaderCandidates(text);
  for (const candidate of scan.candidates) {
    const state = { operations: 0 };
    const value =
      candidate.complete && !candidate.oversized
        ? evaluateStaticString(
            text,
            candidate.argumentStart,
            candidate.argumentEnd,
            scan.bindings,
            state,
          )
        : null;
    if (value !== null) {
      const moduleName =
        !legacyOnly || legacySpecifierAllowed(value, allowRelative)
          ? moduleSpecifierName(value, moduleNames)
          : null;
      if (moduleName !== null) references.add(moduleName);
      continue;
    }
    if (legacyOnly && !legacySpecifierHintAllowed(candidate.argument, allowRelative)) continue;
    for (const moduleName of moduleNames) {
      if (hasModuleStemHint(candidate.argument, moduleName)) references.add(moduleName);
    }
  }
  return references;
}

function pathReferencePattern(path) {
  const escaped = path.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
  return new RegExp(`(?:^|[\\s"'\\x60])${escaped}(?=$|[\\s"'\\x60])`, "u");
}

function hasUnallowedPathReference(filePath, text, removedPath) {
  const pattern = pathReferencePattern(removedPath);
  const matcher = new RegExp(pattern.source, `${pattern.flags}g`);
  let match;
  while ((match = matcher.exec(text)) !== null) {
    if (
      filePath !== "packages/sytui-testing/test/dirty-equivalence.test.ts" ||
      removedPath !== "packages/sytui-core/src/frame.ts" ||
      !rangeContains(
        text,
        /const TEST_IMPLEMENTATION = Object\.freeze\(\{[\s\S]*?\}\);/u,
        match.index,
      )
    ) {
      return true;
    }
  }
  return false;
}

function sourceViolations(relativePathValue, text, rules) {
  const violations = [];
  const dynamicModules = dynamicModuleReferenceNames(text, rules.modules);
  for (const path of rules.paths) {
    if (hasUnallowedPathReference(relativePathValue, text, path)) {
      violations.push(`removed path ${path}`);
    }
  }
  for (const moduleName of rules.modules) {
    if (
      dynamicModules.has(moduleName) ||
      moduleReferencePatterns(moduleName).some((pattern) => pattern.test(text))
    ) {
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
  for (const removedPath of REMOVAL_RULES.paths) {
    if (hasUnallowedPathReference(path, text, removedPath)) {
      violations.push(`removed path ${removedPath}`);
    }
  }
  for (const moduleName of REMOVAL_RULES.modules) {
    if (
      dynamicModules.has(moduleName) ||
      legacyModuleReferencePatterns(moduleName, allowRelative).some((pattern) => pattern.test(text))
    ) {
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
      const sourcePath = name === "@sytui/core" ? "@sytui/core" : path;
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
