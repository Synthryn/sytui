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
  return text.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/gu,
    (value) => value.replace(/[^\r\n]/gu, " "),
  );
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
