#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { LanguageVariant, SyntaxKind } from "typescript/unstable/ast";
import { createScanner } from "typescript/unstable/ast/scanner";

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
const REGULAR_EXPRESSION_PREFIXES = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);
const REGULAR_EXPRESSION_CONTROL_PARENS = new Set([
  "catch",
  "for",
  "if",
  "switch",
  "while",
  "with",
]);
const IGNORED_DIRECTORY_NAMES = new Set([".cache", "coverage", "node_modules", "results"]);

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
  for (const directory of artifactDirectories(root)) collectCodeFiles(directory, files, false);
  return files.toSorted(compareStrings);
}

function moduleStem(path) {
  return path.replace(/(?:\.js\.map|\.d\.ts|\.(?:[cm]?(?:js|ts|jsx|tsx)))$/u, "");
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

function token(kind, text, value, identifier = false) {
  return { kind, text, value, identifier };
}

function canStartRegularExpression(previous) {
  if (previous === undefined) return true;
  if (previous.closesControlParen === true) return true;
  if (previous.identifier) return REGULAR_EXPRESSION_PREFIXES.has(previous.text);
  if (
    previous.kind === SyntaxKind.NumericLiteral ||
    previous.kind === SyntaxKind.BigIntLiteral ||
    previous.kind === SyntaxKind.StringLiteral ||
    previous.kind === SyntaxKind.NoSubstitutionTemplateLiteral ||
    previous.kind === SyntaxKind.RegularExpressionLiteral ||
    previous.kind === SyntaxKind.ThisKeyword ||
    previous.kind === SyntaxKind.SuperKeyword ||
    previous.kind === SyntaxKind.TrueKeyword ||
    previous.kind === SyntaxKind.FalseKeyword ||
    previous.kind === SyntaxKind.NullKeyword ||
    previous.kind === SyntaxKind.CloseParenToken ||
    previous.kind === SyntaxKind.CloseBracketToken ||
    previous.kind === SyntaxKind.CloseBraceToken ||
    previous.kind === SyntaxKind.PlusPlusToken ||
    previous.kind === SyntaxKind.MinusMinusToken ||
    previous.kind === SyntaxKind.LastTemplateToken
  ) {
    return false;
  }
  return true;
}

function tokenize(text) {
  const scanner = createScanner(true, LanguageVariant.Standard, text);
  const tokens = [];
  const parenthesisKinds = [];
  const templateFrames = [];
  let previous;
  while (true) {
    let kind = scanner.scan();
    if (kind === SyntaxKind.SlashToken && canStartRegularExpression(previous)) {
      kind = scanner.reScanSlashToken();
    }
    const current = token(
      kind,
      scanner.getTokenText(),
      scanner.getTokenValue(),
      scanner.isIdentifier(),
    );
    if (kind === SyntaxKind.OpenParenToken) {
      parenthesisKinds.push(
        previous !== undefined && REGULAR_EXPRESSION_CONTROL_PARENS.has(previous.text)
          ? "control"
          : "normal",
      );
    } else if (kind === SyntaxKind.CloseParenToken) {
      current.closesControlParen = parenthesisKinds.pop() === "control";
    }
    tokens.push(current);
    if (kind === SyntaxKind.TemplateHead) {
      templateFrames.push({ depth: 1 });
    } else if (kind === SyntaxKind.OpenBraceToken && templateFrames.length > 0) {
      const frame = templateFrames.at(-1);
      if (frame !== undefined) frame.depth += 1;
    } else if (kind === SyntaxKind.CloseBraceToken && templateFrames.length > 0) {
      const frame = templateFrames.at(-1);
      if (frame !== undefined) {
        frame.depth -= 1;
        if (frame.depth === 0) {
          const templateKind = scanner.reScanTemplateToken(false);
          const template = token(
            templateKind,
            scanner.getTokenText(),
            scanner.getTokenValue(),
            scanner.isIdentifier(),
          );
          tokens.push(template);
          if (templateKind === SyntaxKind.TemplateMiddle) frame.depth = 1;
          else if (templateKind === SyntaxKind.LastTemplateToken) templateFrames.pop();
          previous = template;
          continue;
        }
      }
    }
    previous = current;
    if (kind === SyntaxKind.EndOfFile) break;
  }
  return tokens;
}

function isToken(tokenValue, value) {
  return typeof value === "number" ? tokenValue?.kind === value : tokenValue?.text === value;
}

function nextString(tokens, index) {
  const value = tokens[index];
  if (
    value?.kind === SyntaxKind.StringLiteral ||
    value?.kind === SyntaxKind.NoSubstitutionTemplateLiteral
  ) {
    return value.value;
  }
  return null;
}

function importModule(tokens, index) {
  const next = tokens[index + 1];
  if (next?.kind === SyntaxKind.StringLiteral) return next.value;
  if (isToken(next, "(")) return nextString(tokens, index + 2);
  return null;
}

function declarationModule(tokens, index, keyword) {
  let cursor = index + 1;
  let braces = 0;
  if (keyword === "export" && isToken(tokens[cursor], "type")) cursor += 1;
  if (keyword === "export" && !isToken(tokens[cursor], "{") && !isToken(tokens[cursor], "*")) {
    return null;
  }
  for (; cursor < tokens.length; cursor += 1) {
    const current = tokens[cursor];
    if (isToken(current, "{")) {
      braces += 1;
    } else if (isToken(current, "}")) {
      braces = Math.max(0, braces - 1);
    } else if (braces === 0 && isToken(current, "from")) {
      return nextString(tokens, cursor + 1);
    } else if (braces === 0 && isToken(current, ";")) {
      return null;
    }
  }
  return null;
}

function importEqualsModule(tokens, index) {
  let cursor = index + 1;
  while (cursor < tokens.length && !isToken(tokens[cursor], ";")) {
    if (isToken(tokens[cursor], "=") && isToken(tokens[cursor + 1], "require")) {
      return nextString(tokens, cursor + 3);
    }
    cursor += 1;
  }
  return null;
}

function requireModule(tokens, index) {
  let cursor = index + 1;
  if (isToken(tokens[cursor], ".") && isToken(tokens[cursor + 1], "resolve")) cursor += 2;
  if (!isToken(tokens[cursor], "(")) return null;
  return nextString(tokens, cursor + 1);
}

function findRetiredModule(tokens, filePath, relativeModules) {
  for (let index = 0; index < tokens.length; index += 1) {
    const current = tokens[index];
    if (current === undefined) continue;
    const previous = tokens[index - 1];
    let specifier = null;
    if (current.text === "import" && !isToken(previous, ".")) {
      specifier =
        importModule(tokens, index) ??
        importEqualsModule(tokens, index) ??
        declarationModule(tokens, index, "import");
    } else if (current.text === "export" && !isToken(previous, ".")) {
      specifier = declarationModule(tokens, index, "export");
    } else if (current.text === "require" && !isToken(previous, ".")) {
      specifier = requireModule(tokens, index);
    } else if (
      current.text === "module" &&
      !isToken(previous, ".") &&
      isToken(tokens[index + 1], ".") &&
      isToken(tokens[index + 2], "require")
    ) {
      specifier = requireModule(tokens, index + 2);
    }
    const retired =
      specifier === null ? null : retiredModuleSpecifier(specifier, filePath, relativeModules);
    if (retired !== null) return retired;
  }
  return null;
}

function findRetiredIdentifier(tokens) {
  for (const current of tokens) {
    if (current.identifier && RETIRED_IDENTIFIER_SET.has(current.value)) return current.value;
  }
  return null;
}

function assertRetiredPathsAbsent(root) {
  for (const path of [...RETIRED_MODULE_PATHS, ...RETIRED_ARTIFACT_PATHS]) {
    if (existsSync(join(root, path)))
      throw new Error(`retired retained-host module exists: ${path}`);
  }
}

function assertNoRetiredImportsOrIdentifiers(root) {
  const relativeModules = retiredRelativeModules(root);
  for (const path of sourceFiles(root)) {
    const relativePath = relative(root, path).split(sep).join("/");
    const text = readFileSync(path, "utf8");
    const tokens = tokenize(text);
    const retiredModule = findRetiredModule(tokens, path, relativeModules);
    if (retiredModule !== null) {
      throw new Error(
        `retired retained-host module import remains in ${relativePath}: ${retiredModule}`,
      );
    }
    const retiredIdentifier = findRetiredIdentifier(tokens);
    if (retiredIdentifier !== null) {
      throw new Error(
        `retired retained-host identifier remains in ${relativePath}: ${retiredIdentifier}`,
      );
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
