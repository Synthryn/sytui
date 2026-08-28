#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { API as TypeScriptAPI } from "typescript/unstable/sync";
import {
  isCallExpression,
  isExportDeclaration,
  isExternalModuleReference,
  isIdentifier,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isImportExpression,
  isImportTypeNode,
  isLiteralTypeNode,
  isPropertyAccessExpression,
  isStringLiteralLikeNode,
} from "typescript/unstable/ast";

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

const RETIRED_IDENTIFIER_SET = new Set(RETIRED_IDENTIFIERS);
const RETIRED_PACKAGE_SPECIFIERS = new Map(
  RETIRED_MODULE_NAMES.map((name) => [`@sytui/core/${name}`, name]),
);

const SOURCE_ROOTS = Object.freeze(["benchmarks", "examples", "packages", "scripts"]);
const ARTIFACT_ROOTS = Object.freeze(["benchmarks", "examples", "packages"]);
const SOURCE_FILE_PATTERN = /\.(?:[cm]?(?:js|ts|jsx|tsx))$/u;
const IGNORED_DIRECTORY_NAMES = new Set(["node_modules"]);
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const AST_FILE_BATCH_SIZE = 256;

function compareStrings(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function sortedEntries(directory) {
  return readdirSync(directory, { withFileTypes: true }).toSorted((left, right) => {
    return compareStrings(left.name, right.name);
  });
}

function collectCodeFiles(directory, files, skipDist) {
  for (const entry of sortedEntries(directory)) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_DIRECTORY_NAMES.has(entry.name) || (skipDist && entry.name === "dist")) continue;
      collectCodeFiles(path, files, skipDist);
    } else if (SOURCE_FILE_PATTERN.test(entry.name)) {
      files.push(path);
    }
  }
}

function collectRootCodeFiles(root, files) {
  for (const entry of sortedEntries(root)) {
    if (entry.isFile() && SOURCE_FILE_PATTERN.test(entry.name)) {
      files.push(join(root, entry.name));
    }
  }
}

function packageDirectories(root) {
  const directories = [];
  for (const rootName of ["examples", "packages"]) {
    const workspaceRoot = join(root, rootName);
    if (!existsSync(workspaceRoot)) continue;
    for (const entry of sortedEntries(workspaceRoot)) {
      if (!entry.isDirectory() || IGNORED_DIRECTORY_NAMES.has(entry.name)) continue;
      const directory = join(workspaceRoot, entry.name);
      if (existsSync(join(directory, "package.json"))) directories.push(directory);
    }
  }
  return directories;
}

function packedCodeFiles(packageDirectory, repositoryRoot) {
  const result = spawnSync(
    NPM_COMMAND,
    ["pack", "--dry-run", "--ignore-scripts", "--json", "--loglevel=error"],
    {
      cwd: packageDirectory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
      windowsHide: true,
    },
  );
  const packagePath = relative(repositoryRoot, packageDirectory).split(sep).join("/");
  if (result.error !== undefined) {
    throw new Error(`could not list packed files for ${packagePath}: ${result.error.message}`, {
      cause: result.error,
    });
  }
  if (result.status !== 0) {
    throw new Error(`could not list packed files for ${packagePath}: npm pack failed`);
  }
  let records;
  try {
    records = JSON.parse(result.stdout);
  } catch (cause) {
    throw new Error(`could not list packed files for ${packagePath}: invalid npm output`, {
      cause,
    });
  }
  const record = Array.isArray(records) ? records[0] : undefined;
  const packedFiles =
    record !== null && typeof record === "object" && Array.isArray(record?.files)
      ? record.files
      : null;
  if (packedFiles === null) {
    throw new Error(`could not list packed files for ${packagePath}: no file list returned`);
  }
  return packedFiles.flatMap((file) => {
    if (file === null || typeof file !== "object" || typeof file.path !== "string") return [];
    const absolutePath = resolve(packageDirectory, file.path);
    const packageRelativePath = relative(packageDirectory, absolutePath);
    if (packageRelativePath.startsWith(`..${sep}`) || packageRelativePath === "..") return [];
    return SOURCE_FILE_PATTERN.test(packageRelativePath) ? [absolutePath] : [];
  });
}

function packedArtifactFiles(root) {
  const files = [];
  const packagedRoots = new Set();
  for (const packageDirectory of packageDirectories(root)) {
    packagedRoots.add(packageDirectory);
    files.push(...packedCodeFiles(packageDirectory, root));
  }
  return { files, packagedRoots };
}

function artifactDirectories(root) {
  const directories = [];
  for (const rootName of ARTIFACT_ROOTS) {
    const workspaceRoot = join(root, rootName);
    if (!existsSync(workspaceRoot)) continue;
    if (rootName === "benchmarks") {
      const benchmarkDist = join(workspaceRoot, "dist");
      if (existsSync(benchmarkDist)) directories.push(benchmarkDist);
      continue;
    }
    for (const entry of sortedEntries(workspaceRoot)) {
      if (!entry.isDirectory() || entry.name === "node_modules") continue;
      const dist = join(workspaceRoot, entry.name, "dist");
      if (existsSync(dist)) directories.push(dist);
    }
  }
  return directories;
}

function sourceFiles(root) {
  const files = [];
  collectRootCodeFiles(root, files);
  for (const sourceRoot of SOURCE_ROOTS) {
    const directory = join(root, sourceRoot);
    if (existsSync(directory)) collectCodeFiles(directory, files, true);
  }
  const packed = packedArtifactFiles(root);
  files.push(...packed.files);
  for (const directory of artifactDirectories(root)) {
    if (packed.packagedRoots.has(dirname(directory))) continue;
    collectCodeFiles(directory, files, false);
  }
  return [...new Set(files)].toSorted(compareStrings);
}

function moduleStem(path) {
  return path.replace(/(?:\.js\.map|\.d\.[cm]?ts|\.(?:[cm]?(?:js|ts|jsx|tsx)))$/u, "");
}

function retiredRelativeModules(root) {
  return new Map(
    [...RETIRED_MODULE_PATHS, ...RETIRED_ARTIFACT_PATHS].map((path) => {
      const stem = moduleStem(resolve(root, path));
      return [stem, basename(stem)];
    }),
  );
}

function retiredModuleSpecifier(value, filePath, relativeModules) {
  const packageName = RETIRED_PACKAGE_SPECIFIERS.get(value);
  if (packageName !== undefined) return packageName;
  const normalized = value.replaceAll("\\", "/").split(/[?#]/u, 1)[0] ?? "";
  if (!normalized.startsWith(".")) return null;
  const resolvedPath = resolve(dirname(filePath), normalized);
  return relativeModules.get(moduleStem(resolvedPath)) ?? null;
}

function stringLiteralValue(node) {
  return node !== undefined && isStringLiteralLikeNode(node) ? node.text : null;
}

function importTypeModule(node) {
  if (!isImportTypeNode(node) || !isLiteralTypeNode(node.argument)) return null;
  return stringLiteralValue(node.argument.literal);
}

function importEqualsModule(node) {
  if (!isImportEqualsDeclaration(node) || !isExternalModuleReference(node.moduleReference)) {
    return null;
  }
  return stringLiteralValue(node.moduleReference.expression);
}

function requireCallModule(node) {
  if (!isCallExpression(node)) return null;
  const expression = node.expression;
  const directRequire = isIdentifier(expression) && expression.text === "require";
  const moduleRequire =
    isPropertyAccessExpression(expression) &&
    isIdentifier(expression.expression) &&
    expression.expression.text === "module" &&
    isIdentifier(expression.name) &&
    expression.name.text === "require";
  const requireResolve =
    isPropertyAccessExpression(expression) &&
    isIdentifier(expression.expression) &&
    expression.expression.text === "require" &&
    isIdentifier(expression.name) &&
    expression.name.text === "resolve";
  if (!directRequire && !moduleRequire && !requireResolve) return null;
  return stringLiteralValue(node.arguments?.[0]);
}

function importExpressionModule(node) {
  if (!isCallExpression(node) || !isImportExpression(node.expression)) return null;
  return stringLiteralValue(node.arguments?.[0]);
}

function declarationModule(node) {
  if (!isImportDeclaration(node) && !isExportDeclaration(node)) return null;
  return stringLiteralValue(node.moduleSpecifier);
}

function nodeModuleSpecifier(node) {
  return (
    declarationModule(node) ??
    importEqualsModule(node) ??
    importTypeModule(node) ??
    importExpressionModule(node) ??
    requireCallModule(node)
  );
}

function inspectSourceFile(sourceFile, filePath, relativeModules) {
  let retiredModule = null;
  let retiredIdentifier = null;
  function visit(node) {
    if (retiredIdentifier === null && isIdentifier(node) && RETIRED_IDENTIFIER_SET.has(node.text)) {
      retiredIdentifier = node.text;
    }
    if (retiredModule === null) {
      const specifier = nodeModuleSpecifier(node);
      if (specifier !== null) {
        retiredModule = retiredModuleSpecifier(specifier, filePath, relativeModules);
      }
    }
    node.forEachChild(visit);
  }
  sourceFile.forEachChild(visit);
  return { retiredModule, retiredIdentifier };
}

function assertNoRetiredImportsOrIdentifiersInBatch(root, paths, relativeModules) {
  const api = new TypeScriptAPI({
    cwd: root,
    fs: {
      readFile: (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
    },
  });
  const snapshot = api.updateSnapshot({ openFiles: paths });
  try {
    for (const path of paths) {
      const project = snapshot.getDefaultProjectForFile(path);
      const sourceFile = project?.program.getSourceFile(path);
      if (sourceFile === undefined) {
        throw new Error(`could not parse source file for retained host removal check: ${path}`);
      }
      const inspected = inspectSourceFile(sourceFile, path, relativeModules);
      const retiredModule = inspected.retiredModule;
      if (retiredModule !== null) {
        const relativePath = relative(root, path).split(sep).join("/");
        throw new Error(
          `retired retained-host module import remains in ${relativePath}: ${String(retiredModule)}`,
        );
      }
      const retiredIdentifier = inspected.retiredIdentifier;
      if (retiredIdentifier !== null) {
        const relativePath = relative(root, path).split(sep).join("/");
        throw new Error(
          `retired retained-host identifier remains in ${relativePath}: ${String(retiredIdentifier)}`,
        );
      }
    }
  } finally {
    snapshot.dispose();
    api.close();
  }
}

function assertRetiredPathsAbsent(root) {
  for (const path of [...RETIRED_MODULE_PATHS, ...RETIRED_ARTIFACT_PATHS]) {
    if (existsSync(join(root, path)))
      throw new Error(`retired retained-host module exists: ${path}`);
  }
}

function assertNoRetiredImportsOrIdentifiers(root) {
  const relativeModules = retiredRelativeModules(root);
  const paths = sourceFiles(root);
  if (paths.length === 0) return;
  for (let start = 0; start < paths.length; start += AST_FILE_BATCH_SIZE) {
    assertNoRetiredImportsOrIdentifiersInBatch(
      root,
      paths.slice(start, start + AST_FILE_BATCH_SIZE),
      relativeModules,
    );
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
