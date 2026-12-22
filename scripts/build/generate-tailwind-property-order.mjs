#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { canonicalJson } from "../lib/canonical-json.mjs";

export const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
export const PROPERTY_ORDER_PATH = "spec/tailwind-property-order.json";
export const NATIVE_ORDER_PATH =
  "crates/sytui-engine-style-runtime/src/style_authoring/property_order_data.rs";
export const SOURCE = Object.freeze({
  id: "tailwindcss.utilities",
  url: "https://raw.githubusercontent.com/tailwindlabs/tailwindcss/v4.3.5/packages/tailwindcss/src/utilities.ts",
  version: "4.3.5",
  snapshotPath: "spec/tailwind-compat-tailwind-utilities.ts",
  hashAlgorithm: "sha256",
});
const CONTRACT_ID = "sytui.tailwind.property-order";
const REVISION = "0.2";
const SCHEMA_VERSION = "0.1";
const DEFAULT_DATE = "2026-12-21";

const RUNTIME_ALIASES = Object.freeze({
  fg: "text",
  width: "w",
  height: "h",
  "min-width": "min-w",
  "max-width": "max-w",
  "min-height": "min-h",
  "max-height": "max-h",
});

const CALL_PATTERN =
  /(?:\butilities\.(?:static|functional)|\b(?:staticUtility|functionalUtility|spacingUtility|colorUtility|borderSideUtility|maskEdgeUtility|maskStopUtility|gradientStopUtility))\s*\(/gu;
const FUNCTION_PATTERN = /\bfunction(?:\s+[A-Za-z_$][\w$]*)?\s*\(/gu;
const LOOP_PATTERN = /\bfor\s*\(/gu;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const MATCH_PATTERN = /\*$/u;
// Only families the engine can execute; the spec artifact still lists every registration.
const RUNTIME_EXECUTABLE_PATTERNS = Object.freeze([
  "row",
  "col",
  "grow",
  "gap",
  "p",
  "w",
  "h",
  "min-w",
  "min-h",
  "size",
  "text",
  "bg",
  "border",
  "rounded",
  "opacity",
]);
const RUNTIME_EXECUTABLE_EXACT = Object.freeze([
  "p-px",
  "size-auto",
  "w-full",
  "w-auto",
  "h-full",
  "h-auto",
  "overflow-clip",
  "overflow-hidden",
  "overflow-visible",
  "overflow-scroll",
  "truncate",
  "italic",
  "underline",
]);
const RUNTIME_EXECUTABLE_PATTERN_SET = new Set(RUNTIME_EXECUTABLE_PATTERNS);
const RUNTIME_EXECUTABLE_EXACT_SET = new Set(RUNTIME_EXECUTABLE_EXACT);

// Ranked in the native table although not executable, so they skip the unknown-root fallback.
const PROPERTY_ORDER_NAMESPACES = Object.freeze([
  "gap",
  "gap-x",
  "gap-y",
  "space-x",
  "space-y",
  "divide",
  "divide-x",
  "divide-y",
  "p",
  "px",
  "py",
  "ps",
  "pe",
  "pbs",
  "pbe",
  "pt",
  "pr",
  "pb",
  "pl",
  "m",
  "mx",
  "my",
  "ms",
  "me",
  "mbs",
  "mbe",
  "mt",
  "mr",
  "mb",
  "ml",
]);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function artifactDigest(artifact) {
  const { digest: _digest, ...payload } = artifact;
  return sha256(Buffer.from(canonicalJson(payload), "utf8"));
}

function sourceLine(source, offset) {
  let line = 1;
  for (let index = 0; index < offset; index += 1) if (source[index] === "\n") line += 1;
  return line;
}

function skipString(source, index, quote) {
  for (let cursor = index + 1; cursor < source.length; cursor += 1) {
    if (source[cursor] === "\\") {
      cursor += 1;
    } else if (source[cursor] === quote) {
      return cursor + 1;
    }
  }
  return source.length;
}

function findMatching(source, open, opening = "(", closing = ")") {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (character === "'" || character === '"' || character === "`") {
      index = skipString(source, index, character) - 1;
      continue;
    }
    if (character === "/" && next === "/") {
      const end = source.indexOf("\n", index + 2);
      index = end < 0 ? source.length : end;
      continue;
    }
    if (character === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    if (character === opening) depth += 1;
    else if (character === closing && --depth === 0) return index;
  }
  throw new Error(`tailwind property order: unterminated ${opening}${closing}`);
}

function nextOpeningBrace(source, offset, end) {
  for (let index = offset; index < end; index += 1) {
    const character = source[index];
    if (character === "'" || character === '"' || character === "`") {
      index = skipString(source, index, character) - 1;
      continue;
    }
    if (character === "{") return index;
  }
  return -1;
}

function functionRanges(source, start, end) {
  const ranges = [];
  for (const match of source.slice(start, end).matchAll(FUNCTION_PATTERN)) {
    const absolute = start + match.index;
    const open = absolute + match[0].length - 1;
    const close = findMatching(source, open);
    const body = nextOpeningBrace(source, close + 1, end);
    if (body < 0) continue;
    ranges.push([body, findMatching(source, body, "{", "}")]);
  }
  return ranges;
}

function splitTopLevel(value) {
  const parts = [];
  let start = 0;
  let round = 0;
  let square = 0;
  let curly = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "'" || character === '"' || character === "`") {
      index = skipString(value, index, character) - 1;
      continue;
    }
    if (character === "(") round += 1;
    else if (character === ")") round -= 1;
    else if (character === "[") square += 1;
    else if (character === "]") square -= 1;
    else if (character === "{") curly += 1;
    else if (character === "}") curly -= 1;
    else if (character === "," && round === 0 && square === 0 && curly === 0) {
      parts.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(value.slice(start).trim());
  return parts.filter(Boolean);
}

function parseQuoted(value) {
  const trimmed = value.trim();
  const quote = trimmed[0];
  if ((quote !== "'" && quote !== '"') || trimmed.at(-1) !== quote) return undefined;
  return trimmed.slice(1, -1).replaceAll(`\\${quote}`, quote).replaceAll("\\\\", "\\");
}

function parseLoopValues(header) {
  const ofIndex = header.indexOf(" of ");
  if (ofIndex < 0) return undefined;
  const binding = header
    .slice(0, ofIndex)
    .replace(/^.*?\b(?:let|const)\s+/u, "")
    .trim();
  const iterableStart = header.indexOf("[", ofIndex);
  if (iterableStart < 0) return undefined;
  const iterableEnd = findMatching(header, iterableStart, "[", "]");
  const rawValues = splitTopLevel(header.slice(iterableStart + 1, iterableEnd));
  const values = rawValues.map((raw) => {
    const tuple = raw.trim().startsWith("[") ? splitTopLevel(raw.trim().slice(1, -1)) : null;
    if (tuple !== null) return tuple.map(parseQuoted);
    return parseQuoted(raw);
  });
  if (
    values.some(
      (value) =>
        value === undefined ||
        (Array.isArray(value) && (value[0] === undefined || typeof value[0] !== "string")),
    )
  ) {
    return undefined;
  }
  const names = binding.startsWith("[") ? splitTopLevel(binding.slice(1, -1)) : [binding];
  if (names.some((name) => !/^[A-Za-z_$][\w$]*$/u.test(name))) return undefined;
  return { names, values };
}

function loopContexts(source, start, end) {
  const contexts = [];
  for (const match of source.slice(start, end).matchAll(LOOP_PATTERN)) {
    const absolute = start + match.index;
    const open = absolute + match[0].length - 1;
    const close = findMatching(source, open);
    const body = nextOpeningBrace(source, close + 1, end);
    if (body < 0) continue;
    const bodyClose = findMatching(source, body, "{", "}");
    const parsed = parseLoopValues(source.slice(open + 1, close));
    if (parsed !== undefined) contexts.push({ ...parsed, start: body, end: bodyClose });
  }
  return contexts;
}

function contextsAt(contexts, offset) {
  return contexts.filter(({ start, end }) => offset > start && offset < end);
}

function contextValues(contexts, name) {
  let values = [undefined];
  for (const context of contexts) {
    const position = context.names.indexOf(name);
    if (position < 0) continue;
    const next = context.values.map((value) => (Array.isArray(value) ? value[position] : value));
    values = values[0] === undefined ? next : values;
  }
  return values;
}

function rootExpressions(raw, contexts) {
  const trimmed = raw.trim();
  const quoted = parseQuoted(trimmed);
  if (quoted !== undefined) return [{ value: quoted, interpolated: false }];
  if (trimmed.startsWith("`") && trimmed.endsWith("`")) {
    const template = trimmed.slice(1, -1);
    const names = [...template.matchAll(/\$\{\s*([A-Za-z_$][\w$]*)\s*\}/gu)].map(
      (match) => match[1],
    );
    let values = [{ value: template, interpolated: true }];
    for (const name of names) {
      const marker = "${" + name + "}";
      const candidates = contextValues(contexts, name);
      values = values.flatMap((value) =>
        candidates.map((candidate) => ({
          value: value.value.replace(marker, candidate === undefined ? marker : String(candidate)),
          interpolated: true,
        })),
      );
    }
    if (names.length === 0) return [{ value: template, interpolated: false }];
    if (values.length > 0 && values.every(({ value }) => !value.includes("${"))) {
      return values.map(({ value }) => ({ value, interpolated: false }));
    }
    return [{ value: template.replace(/\$\{[^}]+\}/gu, "*"), interpolated: true }];
  }
  const values = contextValues(contexts, trimmed);
  if (values[0] !== undefined) return values.map((value) => ({ value, interpolated: false }));
  return [{ value: trimmed.replaceAll(/\s+/gu, " "), interpolated: true }];
}

function callArguments(source, open, close) {
  return splitTopLevel(source.slice(open + 1, close));
}

function normalizeRoot(value) {
  let root = value.trim().replace(/^['"]|['"]$/gu, "");
  if (root.endsWith("*")) root = root.slice(0, -1);
  if (root.endsWith("-")) root = root.slice(0, -1);
  return root;
}

const PATTERN_REGISTRATIONS = new Set([
  "functional",
  "functionalUtility",
  "spacingUtility",
  "colorUtility",
  "borderSideUtility",
  "maskEdgeUtility",
  "maskStopUtility",
  "gradientStopUtility",
]);

function registrationName(callText) {
  if (callText.includes("utilities.static")) return "static";
  if (callText.includes("utilities.functional")) return "functional";
  return callText.match(
    /(?:staticUtility|functionalUtility|spacingUtility|colorUtility|borderSideUtility|maskEdgeUtility|maskStopUtility|gradientStopUtility)/u,
  )[0];
}

function isPatternRegistration(name, root, rootValue) {
  return PATTERN_REGISTRATIONS.has(name) || root.includes("*") || rootValue.interpolated;
}

function registrationVariants(name, normalized, pattern, body) {
  const supportsNegative = /\bsupportsNegative\s*(?:=|:)\s*true\b/gu.test(body);
  if (name === "spacingUtility") {
    return [
      ...(supportsNegative ? [{ root: `-${normalized}-px`, pattern: false }] : []),
      { root: `${normalized}-px`, pattern: false },
      ...(supportsNegative ? [{ root: `-${normalized}`, pattern: true }] : []),
      { root: normalized, pattern: true },
    ];
  }
  if (name === "functionalUtility") {
    return [
      ...(supportsNegative ? [{ root: `-${normalized}`, pattern: true }] : []),
      { root: normalized, pattern: true },
    ];
  }
  if (PATTERN_REGISTRATIONS.has(name)) return [{ root: normalized, pattern: true }];
  return [{ root: normalized, pattern }];
}

function registrationEntries(source, start, end) {
  const contexts = loopContexts(source, start, end);
  const functions = functionRanges(source, start, end);
  const entries = [];
  for (const match of source.slice(start, end).matchAll(CALL_PATTERN)) {
    const offset = start + match.index;
    const callEnd = findMatching(source, offset + match[0].length - 1);
    const body = source.slice(offset, callEnd + 1);
    const prefix = source.slice(Math.max(start, offset - 32), offset);
    if (/\bfunction(?:\s+[A-Za-z_$][\w$]*)?\s*$/u.test(prefix)) continue;
    const name = registrationName(match[0]);
    if (functions.some(([left, right]) => offset > left && offset < right)) continue;
    const args = callArguments(source, offset + match[0].length - 1, callEnd);
    const first = args[0];
    if (first === undefined) continue;
    const roots = rootExpressions(first, contextsAt(contexts, offset));
    for (const rootValue of roots) {
      const root = normalizeRoot(rootValue.value);
      if (root === "" || root.includes("=>")) continue;
      const pattern = isPatternRegistration(name, root, rootValue);
      const normalized = root.replace(MATCH_PATTERN, "");
      const add = (entry) =>
        entries.push({
          sourceLine: sourceLine(source, offset),
          registration: name,
          root: entry.root,
          pattern: entry.pattern,
          token: entry.pattern ? `${entry.root}-*` : entry.root,
        });
      for (const variant of registrationVariants(name, normalized, pattern, body)) add(variant);
    }
  }
  return entries;
}

function withDuplicateMetadata(entries) {
  const firstByRoot = new Map();
  const duplicates = new Map();
  const numbered = entries.map((entry, index) => {
    const number = index + 1;
    const key = `${entry.pattern ? "pattern" : "exact"}:${entry.root}`;
    const first = firstByRoot.get(key);
    if (first === undefined) {
      firstByRoot.set(key, number);
      return { index: number, ...entry };
    }
    const duplicate = duplicates.get(key) ?? {
      root: entry.root,
      pattern: entry.pattern,
      firstIndex: first,
      duplicateIndices: [],
    };
    duplicate.duplicateIndices.push(number);
    duplicates.set(key, duplicate);
    return { index: number, duplicateOf: first, ...entry };
  });
  return { entries: numbered, duplicates: [...duplicates.values()] };
}

export function derive(sourceText) {
  const marker = sourceText.indexOf("   * Utility matchers");
  if (marker < 0) throw new Error("tailwind property order: utility matcher marker is missing");
  const start = sourceText.indexOf("\n", marker);
  const end = sourceText.indexOf("\n  return utilities", start);
  if (start < 0 || end < 0 || end <= start)
    throw new Error("tailwind property order: createUtilities body is missing");
  const { entries, duplicates } = withDuplicateMetadata(
    registrationEntries(sourceText, start, end),
  );
  if (entries.length === 0) throw new Error("tailwind property order: no registrations were found");
  return {
    entries,
    duplicateRoots: duplicates,
    counts: {
      registrations: entries.length,
      uniqueRoots: new Set(
        entries.map(({ pattern, root }) => `${pattern ? "pattern" : "exact"}:${root}`),
      ).size,
      duplicateRoots: duplicates.length,
    },
  };
}

function sourceRecord(date, bytes) {
  return { ...SOURCE, retrieved: date, sha256: sha256(bytes) };
}

export function generate({ source, date = DEFAULT_DATE } = {}) {
  const sourcePath = source === undefined ? resolve(ROOT, SOURCE.snapshotPath) : resolve(source);
  const bytes = readFileSync(sourcePath);
  const derived = derive(bytes.toString("utf8"));
  const artifact = {
    contractId: CONTRACT_ID,
    revision: REVISION,
    schemaVersion: SCHEMA_VERSION,
    name: "sytui-tailwind-property-order",
    generatedAt: date,
    sources: [sourceRecord(date, bytes)],
    aliases: RUNTIME_ALIASES,
    ...derived,
  };
  return { ...artifact, digest: artifactDigest(artifact) };
}

function assert(condition, message) {
  if (!condition) throw new Error(`tailwind property order: ${message}`);
}

function compareJson(left, right, label) {
  assert(canonicalJson(left) === canonicalJson(right), `${label} differs from pinned source`);
}

export function validate(artifact, { source, date = artifact?.generatedAt } = {}) {
  assert(artifact?.contractId === CONTRACT_ID, "contractId is unexpected");
  assert(artifact?.revision === REVISION, "revision is unsupported");
  assert(artifact?.schemaVersion === SCHEMA_VERSION, "schemaVersion is unsupported");
  assert(artifact.name === "sytui-tailwind-property-order", "artifact name is unexpected");
  assert(
    typeof artifact.generatedAt === "string" && artifact.generatedAt === date,
    "generatedAt is unstable",
  );
  assert(
    Array.isArray(artifact.sources) && artifact.sources.length === 1,
    "one pinned source is required",
  );
  const record = artifact.sources[0];
  assert(record.id === SOURCE.id, "source id differs");
  assert(record.url === SOURCE.url, "source URL differs");
  assert(record.version === SOURCE.version, "source version differs");
  assert(record.snapshotPath === SOURCE.snapshotPath, "source snapshot path differs");
  assert(record.retrieved === artifact.generatedAt, "source retrieval date differs");
  assert(record.hashAlgorithm === SOURCE.hashAlgorithm, "source hash algorithm differs");
  assert(
    typeof record.sha256 === "string" && SHA256_PATTERN.test(record.sha256),
    "source hash is malformed",
  );
  const sourcePath = source === undefined ? resolve(ROOT, SOURCE.snapshotPath) : resolve(source);
  const bytes = readFileSync(sourcePath);
  assert(record.sha256 === sha256(bytes), "source hash differs from pinned source");
  const derived = derive(bytes.toString("utf8"));
  compareJson(artifact.entries, derived.entries, "entries");
  compareJson(artifact.aliases, RUNTIME_ALIASES, "runtime aliases");
  compareJson(artifact.duplicateRoots, derived.duplicateRoots, "duplicate roots");
  compareJson(artifact.counts, derived.counts, "counts");
  runtimeEntries(artifact);
  assert(artifact.digest === artifactDigest(artifact), "artifact digest is stale");
  for (const [index, entry] of artifact.entries.entries()) {
    assert(entry.index === index + 1, `entry ${index + 1} index is unstable`);
    assert(
      typeof entry.root === "string" && entry.root.length > 0,
      `entry ${index + 1} root is empty`,
    );
    assert(
      typeof entry.token === "string" && entry.token.length > 0,
      `entry ${index + 1} token is empty`,
    );
  }
  return artifact.counts;
}

export function assertTailwindPropertyOrderContract(root = ROOT) {
  const artifact = JSON.parse(readFileSync(resolve(root, PROPERTY_ORDER_PATH), "utf8"));
  validate(artifact, {
    source: resolve(root, SOURCE.snapshotPath),
    date: artifact.generatedAt,
  });
  return artifact;
}

function runtimeEntryKey(entry) {
  return `${entry.pattern ? "pattern" : "exact"}:${entry.root}`;
}

export function runtimeEntries(artifact) {
  return artifact.entries.filter((entry) =>
    entry.pattern
      ? RUNTIME_EXECUTABLE_PATTERN_SET.has(entry.root)
      : RUNTIME_EXECUTABLE_EXACT_SET.has(entry.root),
  );
}

function isPropertyOrderNamespace(root) {
  const body = root.startsWith("-") ? root.slice(1) : root;
  return PROPERTY_ORDER_NAMESPACES.some(
    (namespace) => body === namespace || body.startsWith(`${namespace}-`),
  );
}

function propertyOrderEntries(artifact) {
  const executable = new Set(runtimeEntries(artifact).map(runtimeEntryKey));
  return artifact.entries.filter(
    (entry) => executable.has(runtimeEntryKey(entry)) || isPropertyOrderNamespace(entry.root),
  );
}

export function renderNativeOrder(artifact) {
  const entries = propertyOrderEntries(artifact).map(({ index, root, pattern }) => {
    if (!Number.isInteger(index) || index < 0 || index > 9999) {
      throw new Error("native property-order rank is outside its four-digit contract");
    }
    const order = Buffer.from(String(index).padStart(4, "0"), "ascii").toString("hex");
    return `    (${JSON.stringify(root)}, ${pattern}, 0x${order.slice(0, 4)}_${order.slice(4)}),`;
  });
  const aliases = Object.entries(artifact.aliases).map(
    ([alias, target]) => `    (${JSON.stringify(alias)}, ${JSON.stringify(target)}),`,
  );
  return (
    `// Generated from spec/tailwind-property-order.json.
` +
    `pub(super) const ENTRIES: &[(&str, bool, u32)] = &[
${entries.join("\n")}
];

` +
    `pub(super) const ALIASES: &[(&str, &str)] = &[
${aliases.join("\n")}
];
`
  );
}

function writeArtifacts(artifact, { root = ROOT } = {}) {
  writeFileSync(resolve(root, PROPERTY_ORDER_PATH), `${JSON.stringify(artifact, null, 2)}\n`);
  mkdirSync(dirname(resolve(root, NATIVE_ORDER_PATH)), { recursive: true });
  writeFileSync(resolve(root, NATIVE_ORDER_PATH), renderNativeOrder(artifact));
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  const write = process.argv.includes("--write");
  const check = process.argv.includes("--check");
  const sourceIndex = process.argv.indexOf("--source");
  const source = sourceIndex < 0 ? undefined : process.argv[sourceIndex + 1];
  const dateIndex = process.argv.indexOf("--date");
  const date = dateIndex < 0 ? DEFAULT_DATE : process.argv[dateIndex + 1];
  if (write && check) throw new Error("tailwind property order: choose --write or --check");
  const artifact = check
    ? JSON.parse(readFileSync(resolve(ROOT, PROPERTY_ORDER_PATH), "utf8"))
    : generate({ source, date });
  validate(artifact, { source, date });
  if (check) {
    if (readFileSync(resolve(ROOT, NATIVE_ORDER_PATH), "utf8") !== renderNativeOrder(artifact)) {
      throw new Error("tailwind property order: native artifact is stale");
    }
    process.stdout.write("tailwind property order artifacts are clean\n");
  } else if (write) writeArtifacts(artifact);
  else process.stdout.write(`${JSON.stringify(artifact, null, 2)}\n`);
}
