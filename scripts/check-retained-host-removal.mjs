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

const RETIRED_IDENTIFIER_SET = new Set(RETIRED_IDENTIFIERS);
const RETIRED_MODULE_SET = new Set(RETIRED_MODULE_NAMES);

const SOURCE_WORKSPACE_ROOTS = Object.freeze(["examples", "packages"]);
const SOURCE_DIRECTORY_NAMES = Object.freeze(["src", "test", "scripts"]);
const ARTIFACT_ROOTS = Object.freeze(["benchmarks", "examples", "packages"]);
const SOURCE_FILE_PATTERN = /\.(?:c?js|mjs|ts|tsx)$/u;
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
      if (entry.name === "node_modules" || (skipDist && entry.name === "dist")) continue;
      collectCodeFiles(path, files, skipDist);
    } else if (SOURCE_FILE_PATTERN.test(entry.name)) {
      files.push(path);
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
  const benchmarkRoot = join(root, "benchmarks");
  if (existsSync(benchmarkRoot)) collectCodeFiles(benchmarkRoot, files, true);
  for (const workspaceRootName of SOURCE_WORKSPACE_ROOTS) {
    const workspaceRoot = join(root, workspaceRootName);
    if (!existsSync(workspaceRoot)) continue;
    for (const entry of sortedEntries(workspaceRoot)) {
      if (!entry.isDirectory() || entry.name === "node_modules") continue;
      for (const sourceDirectoryName of SOURCE_DIRECTORY_NAMES) {
        const sourceDirectory = join(workspaceRoot, entry.name, sourceDirectoryName);
        if (existsSync(sourceDirectory)) collectCodeFiles(sourceDirectory, files, true);
      }
    }
  }
  for (const directory of artifactDirectories(root)) collectCodeFiles(directory, files, false);
  return files.toSorted(compareStrings);
}

function isIdentifierStart(character) {
  return (
    typeof character === "string" &&
    (character === "$" || character === "_" || /[A-Za-z]/u.test(character))
  );
}

function isIdentifierPart(character) {
  return (
    typeof character === "string" && (isIdentifierStart(character) || /[0-9]/u.test(character))
  );
}

function skipQuoted(text, start, quote) {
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
}

function skipLineComment(text, start) {
  let index = start + 2;
  while (index < text.length && text[index] !== "\r" && text[index] !== "\n") index += 1;
  return index;
}

function skipBlockComment(text, start) {
  const end = text.indexOf("*/", start + 2);
  return end < 0 ? text.length : end + 2;
}

function skipRegularExpression(text, start) {
  let index = start + 1;
  let characterClass = false;
  while (index < text.length) {
    const character = text[index];
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === "\r" || character === "\n") return null;
    if (character === "[") {
      characterClass = true;
      index += 1;
      continue;
    }
    if (character === "]") {
      characterClass = false;
      index += 1;
      continue;
    }
    if (character === "/" && !characterClass) {
      index += 1;
      while (index < text.length && /[A-Za-z]/u.test(text[index])) index += 1;
      return index;
    }
    index += 1;
  }
  return null;
}

function decodeStringLiteral(text, start, end) {
  let value = "";
  for (let index = start + 1; index < end - 1; index += 1) {
    const character = text[index];
    if (character !== "\\") {
      value += character;
      continue;
    }
    const escaped = text[index + 1];
    if (escaped === undefined) break;
    const replacements = {
      b: "\b",
      f: "\f",
      n: "\n",
      r: "\r",
      t: "\t",
      v: "\v",
    };
    if (escaped === "x" || escaped === "u") {
      const digits = escaped === "x" ? 2 : 4;
      const hexadecimal = text.slice(index + 2, index + 2 + digits);
      if (/^[0-9A-Fa-f]+$/u.test(hexadecimal)) {
        value += String.fromCodePoint(Number.parseInt(hexadecimal, 16));
        index += 1 + digits;
        continue;
      }
    }
    value += replacements[escaped] ?? escaped;
    index += 1;
  }
  return value;
}

function token(kind, value, metadata = {}) {
  return { kind, value, ...metadata };
}

function canStartRegularExpression(previous) {
  if (previous === undefined) return true;
  if (previous.closesControlParen === true) return true;
  if (previous.kind === "identifier") {
    return REGULAR_EXPRESSION_PREFIXES.has(previous.value);
  }
  if (previous.kind === "string" || previous.kind === "number" || previous.kind === "template") {
    return false;
  }
  return previous.value !== ")" && previous.value !== "]" && previous.value !== "}";
}

function tokenize(text) {
  const tokens = [];
  const parenthesisKinds = [];

  function scanTemplate(start) {
    let index = start + 1;
    tokens.push(token("template", ""));
    while (index < text.length) {
      const character = text[index];
      if (character === "\\") {
        index += 2;
      } else if (character === "`") {
        return index + 1;
      } else if (character === "$" && text[index + 1] === "{") {
        tokens.push(token("punctuation", "${"));
        index = scanCode(index + 2, true);
      } else {
        index += 1;
      }
    }
    return text.length;
  }

  function scanCode(start, interpolation) {
    let index = start;
    let braces = interpolation ? 1 : 0;
    while (index < text.length) {
      const character = text[index];
      const next = text[index + 1];
      if (character === " " || character === "\t" || character === "\r" || character === "\n") {
        index += 1;
      } else if (character === "/" && next === "/") {
        index = skipLineComment(text, index);
      } else if (character === "/" && next === "*") {
        index = skipBlockComment(text, index);
      } else if (character === '"' || character === "'") {
        const end = skipQuoted(text, index, character);
        tokens.push(token("string", decodeStringLiteral(text, index, end)));
        index = end;
      } else if (character === "`") {
        index = scanTemplate(index);
      } else if (isIdentifierStart(character)) {
        const begin = index;
        index += 1;
        while (index < text.length && isIdentifierPart(text[index])) index += 1;
        tokens.push(token("identifier", text.slice(begin, index)));
      } else if (/[0-9]/u.test(character)) {
        index += 1;
        while (index < text.length && /[0-9A-Za-z_.]/u.test(text[index])) index += 1;
        tokens.push(token("number", ""));
      } else if (character === "/" && canStartRegularExpression(tokens.at(-1))) {
        const end = skipRegularExpression(text, index);
        if (end !== null) {
          index = end;
        } else {
          tokens.push(token("punctuation", character));
          index += 1;
        }
      } else if (character === "(") {
        const previous = tokens.at(-1);
        parenthesisKinds.push(
          previous?.kind === "identifier" && REGULAR_EXPRESSION_CONTROL_PARENS.has(previous.value)
            ? "control"
            : "normal",
        );
        tokens.push(token("punctuation", character));
        index += 1;
      } else if (character === ")") {
        tokens.push(
          token("punctuation", character, {
            closesControlParen: parenthesisKinds.pop() === "control",
          }),
        );
        index += 1;
      } else if (character === "{") {
        tokens.push(token("punctuation", character));
        braces += 1;
        index += 1;
      } else if (character === "}") {
        if (interpolation && braces === 1) {
          tokens.push(token("punctuation", character));
          return index + 1;
        }
        tokens.push(token("punctuation", character));
        braces = Math.max(0, braces - 1);
        index += 1;
      } else {
        tokens.push(token("punctuation", character));
        index += 1;
      }
    }
    return text.length;
  }

  scanCode(0, false);
  return tokens;
}

function isToken(tokenValue, value) {
  return tokenValue?.value === value;
}

function moduleName(value) {
  const normalized = value.replaceAll("\\", "/").split(/[?#]/u, 1)[0] ?? "";
  const last = normalized.split("/").at(-1) ?? "";
  return last.replace(/(?:\.d)?\.(?:[cm]?js|[cm]?ts|jsx|tsx)$/u, "");
}

function retiredModuleSpecifier(value) {
  const name = moduleName(value);
  return RETIRED_MODULE_SET.has(name) ? name : null;
}

function nextString(tokens, index) {
  const value = tokens[index];
  return value?.kind === "string" ? value : null;
}

function importModule(tokens, index) {
  const next = tokens[index + 1];
  if (next?.kind === "string") return next;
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

function requireModule(tokens, index) {
  let cursor = index + 1;
  if (isToken(tokens[cursor], ".") && isToken(tokens[cursor + 1], "resolve")) cursor += 2;
  if (!isToken(tokens[cursor], "(")) return null;
  return nextString(tokens, cursor + 1);
}

function findRetiredModule(tokens) {
  for (let index = 0; index < tokens.length; index += 1) {
    const current = tokens[index];
    if (current?.kind !== "identifier") continue;
    const previous = tokens[index - 1];
    let specifier = null;
    if (current.value === "import" && !isToken(previous, ".")) {
      specifier = importModule(tokens, index) ?? declarationModule(tokens, index, "import");
    } else if (current.value === "export" && !isToken(previous, ".")) {
      specifier = declarationModule(tokens, index, "export");
    } else if (current.value === "require" && !isToken(previous, ".")) {
      specifier = requireModule(tokens, index);
    } else if (
      current.value === "module" &&
      !isToken(previous, ".") &&
      isToken(tokens[index + 1], ".") &&
      isToken(tokens[index + 2], "require")
    ) {
      specifier = requireModule(tokens, index + 2);
    }
    const retired = specifier === null ? null : retiredModuleSpecifier(specifier.value);
    if (retired !== null) return retired;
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
  for (const path of sourceFiles(root)) {
    const relativePath = relative(root, path).split(sep).join("/");
    const text = readFileSync(path, "utf8");
    const tokens = tokenize(text);
    const retiredModule = findRetiredModule(tokens);
    if (retiredModule !== null) {
      throw new Error(
        `retired retained-host module import remains in ${relativePath}: ${retiredModule}`,
      );
    }
    for (const current of tokens) {
      if (current.kind === "identifier" && RETIRED_IDENTIFIER_SET.has(current.value)) {
        throw new Error(
          `retired retained-host identifier remains in ${relativePath}: ${current.value}`,
        );
      }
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
