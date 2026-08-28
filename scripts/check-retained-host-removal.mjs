#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const RETIRED_MODULE_PATHS = Object.freeze([
  "packages/sytui-core/src/faulting-writer.ts",
  "packages/sytui-core/src/lifecycle-state-support.ts",
  "packages/sytui-core/src/lifecycle-state.ts",
  "packages/sytui-core/src/lifecycle-types.ts",
  "packages/sytui-core/src/lifecycle.ts",
  "packages/sytui-core/src/memory-host-support.ts",
  "packages/sytui-core/src/memory-host-types.ts",
  "packages/sytui-core/src/memory-host.ts",
  "packages/sytui-core/src/memory-terminal.ts",
]);

const RETIRED_MODULE_NAMES = Object.freeze(
  RETIRED_MODULE_PATHS.map((path) => basename(path, ".ts")),
);
const RETIRED_ARTIFACT_PATHS = Object.freeze(
  RETIRED_MODULE_PATHS.flatMap((path) => {
    const artifactBase = path.replace("/src/", "/dist/").replace(/\.ts$/u, "");
    return [`${artifactBase}.js`, `${artifactBase}.d.ts`, `${artifactBase}.js.map`];
  }),
);

const RETIRED_IDENTIFIERS = Object.freeze([
  "DEFAULT_RETAINED_QUEUE_CAPACITY",
  "MAX_RETAINED_QUEUE_CAPACITY",
  "MAX_RETAINED_HIT_REGIONS",
  "RetainedCancellationReceipt",
  "RetainedCloseReason",
  "RetainedCloseReceipt",
  "RetainedCommandState",
  "RetainedFocusState",
  "RetainedFrameBuild",
  "RetainedFrameBuildReceipt",
  "RetainedFrameCancellation",
  "RetainedHitMapState",
  "RetainedHitRegion",
  "RetainedHitRegionInput",
  "RetainedHost",
  "RetainedHostError",
  "RetainedHostErrorCode",
  "RetainedHostEvent",
  "RetainedHostOperation",
  "RetainedHostOptions",
  "RetainedHostPhase",
  "RetainedHostResult",
  "RetainedHostState",
  "RetainedInputRoute",
  "RetainedInvalidationReason",
  "RetainedPointerState",
  "RetainedQueueReceipt",
  "RetainedQueuedWork",
  "RetainedRecoveryState",
  "RetainedReductionReceipt",
  "RetainedSceneAdmissionReceipt",
  "RetainedSceneState",
  "RetainedSchedulerInput",
  "RetainedSchedulerState",
  "RetainedState",
  "RetainedViewport",
  "FaultingWriter",
  "FaultingWriterOptions",
  "FaultingWriterSnapshot",
  "MemoryHost",
  "MemoryHostError",
  "MemoryHostErrorClass",
  "MemoryHostErrorCode",
  "MemoryHostErrorUnion",
  "MemoryHostOperation",
  "MemoryHostOptions",
  "MemoryHostPhase",
  "MemoryHostResult",
  "MemoryHostState",
  "MemoryTerminal",
  "MemoryTerminalOptions",
  "MemoryTerminalSnapshot",
  "createFaultingWriter",
  "createMemoryHost",
  "createMemoryTerminal",
  "createRetainedHost",
  "createRetainedHostState",
  "reduceRetainedHostState",
  "selectHostEngine",
  "HostEngineKind",
  "HostEngineSelectionOptions",
  "allowTypeScriptEngine",
  "SYTUI_NATIVE_ENGINE_MIGRATION_ONLY",
]);

const RETIRED_IDENTIFIER_PATTERN = new RegExp(`\\b(?:${RETIRED_IDENTIFIERS.join("|")})\\b`, "u");

const SOURCE_ROOTS = Object.freeze(["benchmarks", "examples", "packages"]);
const SOURCE_FILE_PATTERN = /\.(?:js|mjs|ts|tsx)$/u;
const SKIPPED_DIRECTORIES = new Set(["dist", "node_modules"]);

function sourceFiles(root) {
  const files = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) visit(path);
      } else if (SOURCE_FILE_PATTERN.test(entry.name)) {
        files.push(path);
      }
    }
  };
  for (const directory of SOURCE_ROOTS) {
    const path = join(root, directory);
    if (existsSync(path)) visit(path);
  }
  return files;
}

function stripNonCode(text) {
  const output = text
    .split("")
    .map((character) => (character === "\r" || character === "\n" ? character : " "));

  const mask = (start, end) => {
    for (let index = start; index < end; index += 1) {
      const character = text[index];
      if (character !== "\r" && character !== "\n") output[index] = " ";
    }
  };

  const skipQuoted = (start, quote) => {
    let index = start + 1;
    while (index < text.length) {
      if (text[index] === "\\") {
        index += 2;
        continue;
      }
      if (text[index] === quote) return index + 1;
      index += 1;
    }
    return text.length;
  };

  const skipLineComment = (start) => {
    let index = start + 2;
    while (index < text.length && text[index] !== "\r" && text[index] !== "\n") {
      index += 1;
    }
    return index;
  };

  const skipBlockComment = (start) => {
    const end = text.indexOf("*/", start + 2);
    return end < 0 ? text.length : end + 2;
  };

  let scanCode;
  let scanTemplate;
  let scanInterpolation;

  scanTemplate = (start) => {
    let index = start + 1;
    while (index < text.length) {
      const character = text[index];
      if (character === "\\") {
        mask(index, Math.min(index + 2, text.length));
        index += 2;
      } else if (character === "`") {
        mask(index, index + 1);
        return index + 1;
      } else if (character === "$" && text[index + 1] === "{") {
        mask(index, index + 2);
        index = scanInterpolation(index + 2);
      } else {
        mask(index, index + 1);
        index += 1;
      }
    }
    return text.length;
  };

  scanInterpolation = (start) => {
    let index = start;
    let braces = 1;
    while (index < text.length) {
      const character = text[index];
      const next = text[index + 1];
      if (character === "/" && next === "/") {
        const end = skipLineComment(index);
        mask(index, end);
        index = end;
      } else if (character === "/" && next === "*") {
        const end = skipBlockComment(index);
        mask(index, end);
        index = end;
      } else if (character === '"' || character === "'") {
        const end = skipQuoted(index, character);
        mask(index, end);
        index = end;
      } else if (character === "`") {
        index = scanTemplate(index);
      } else if (character === "{") {
        output[index] = character;
        braces += 1;
        index += 1;
      } else if (character === "}") {
        mask(index, index + 1);
        braces -= 1;
        index += 1;
        if (braces === 0) return index;
      } else {
        output[index] = character;
        index += 1;
      }
    }
    return text.length;
  };

  scanCode = (start) => {
    let index = start;
    while (index < text.length) {
      const character = text[index];
      const next = text[index + 1];
      if (character === "/" && next === "/") {
        const end = skipLineComment(index);
        mask(index, end);
        index = end;
      } else if (character === "/" && next === "*") {
        const end = skipBlockComment(index);
        mask(index, end);
        index = end;
      } else if (character === '"' || character === "'") {
        const end = skipQuoted(index, character);
        mask(index, end);
        index = end;
      } else if (character === "`") {
        index = scanTemplate(index);
      } else {
        output[index] = character;
        index += 1;
      }
    }
  };

  scanCode(0);
  return output.join("");
}

function assertRetiredPathsAbsent(root) {
  for (const path of [...RETIRED_MODULE_PATHS, ...RETIRED_ARTIFACT_PATHS]) {
    if (existsSync(join(root, path)))
      throw new Error(`retired retained-host module exists: ${path}`);
  }
}

function assertNoRetiredImportsOrIdentifiers(root) {
  const modulePattern = new RegExp(
    `(?:from\\s*|import\\s*\\(\\s*|require\\s*\\(\\s*)["'][^"']*/(?:${RETIRED_MODULE_NAMES.join("|")})(?:\\.ts)?["']`,
    "u",
  );
  for (const path of sourceFiles(root)) {
    const relativePath = relative(root, path).split(sep).join("/");
    const text = readFileSync(path, "utf8");
    if (modulePattern.test(text)) {
      throw new Error(`retired retained-host module import remains in ${relativePath}`);
    }
    const code = stripNonCode(text);
    const match = code.match(RETIRED_IDENTIFIER_PATTERN);
    if (match !== null) {
      throw new Error(`retired retained-host identifier remains in ${relativePath}: ${match[0]}`);
    }
  }
}

export function assertRetainedHostRemoval(root) {
  const repositoryRoot = resolve(root);
  assertRetiredPathsAbsent(repositoryRoot);
  assertNoRetiredImportsOrIdentifiers(repositoryRoot);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assertRetainedHostRemoval(resolve(import.meta.dirname, ".."));
  process.stdout.write("retained host removal check passed\n");
}
