import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { parseJsonStrict, serializeCanonicalJson } from "../src/json.ts";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const checkedSpecRoot = resolve(repositoryRoot, "spec/sytui");
const checkedMetadataPath = resolve(checkedSpecRoot, "native-wire.json");
const checkedTypeScriptPath = resolve(
  repositoryRoot,
  "packages/sytui-spec/src/generated/native-wire.ts",
);
const checkedPythonPath = resolve(
  repositoryRoot,
  "crates/sytui-pyo3/python/sytui_reconciler/wire.py",
);
const checkedGoPath = resolve(repositoryRoot, "bindings/go/wire.go");
const mode = process.argv[2] ?? "--write";
if (mode !== "--write" && mode !== "--check") {
  throw new Error("use --write to regenerate wire artifacts or --check to verify them");
}

const temporaryOutputRoot =
  mode === "--check" ? mkdtempSync(resolve(tmpdir(), "sytui-wire-artifacts-")) : null;
const outputSpecRoot = temporaryOutputRoot ?? checkedSpecRoot;
const outputMetadataPath = resolve(outputSpecRoot, "native-wire.json");
const outputTypeScriptPath = temporaryOutputRoot
  ? resolve(temporaryOutputRoot, "native-wire.ts")
  : checkedTypeScriptPath;
const outputPythonPath = temporaryOutputRoot
  ? resolve(temporaryOutputRoot, "wire.py")
  : checkedPythonPath;
const outputGoPath = temporaryOutputRoot ? resolve(temporaryOutputRoot, "wire.go") : checkedGoPath;

try {
  const coreManifest = readJson(resolve(checkedSpecRoot, "manifest.json"), "core manifest");
  const nativeManifest = readJson(
    resolve(checkedSpecRoot, "native-slice-manifest.json"),
    "native slice manifest",
  );
  validateSourceManifests(coreManifest, nativeManifest);

  const metadata = createMetadata(coreManifest, nativeManifest);
  mkdirSync(dirname(outputTypeScriptPath), { recursive: true });
  mkdirSync(dirname(outputPythonPath), { recursive: true });
  mkdirSync(dirname(outputGoPath), { recursive: true });
  writeFileSync(outputMetadataPath, prettyJson(metadata), "utf8");
  writeFileSync(outputTypeScriptPath, renderTypeScript(metadata), "utf8");
  writeFileSync(outputPythonPath, renderPython(metadata), "utf8");
  writeFileSync(outputGoPath, renderGo(metadata), "utf8");
  formatGenerated(outputMetadataPath, outputTypeScriptPath, outputPythonPath, outputGoPath);

  if (mode === "--check") {
    assertFresh(outputMetadataPath, checkedMetadataPath, "native wire metadata");
    assertFresh(outputTypeScriptPath, checkedTypeScriptPath, "native wire TypeScript declarations");
    assertFresh(outputPythonPath, checkedPythonPath, "native wire Python declarations");
    assertFresh(outputGoPath, checkedGoPath, "native wire Go declarations");
  }

  process.stdout.write("native wire artifacts are clean\n");
} finally {
  if (temporaryOutputRoot !== null) rmSync(temporaryOutputRoot, { force: true, recursive: true });
}

function readJson(path, label) {
  const parsed = parseJsonStrict(readFileSync(path, "utf8"));
  if (!parsed.ok) throw new Error(`${label} is invalid JSON: ${parsed.error.code}`);
  return parsed.value;
}

function validateSourceManifests(coreManifest, nativeManifest) {
  if (!isRecord(coreManifest) || !isRecord(nativeManifest)) {
    throw new Error("wire manifests must be JSON objects");
  }
  if (
    coreManifest.contractId !== "sytui.core" ||
    typeof coreManifest.revision !== "string" ||
    coreManifest.hashAlgorithm !== "sha256" ||
    typeof coreManifest.manifestDigest !== "string"
  ) {
    throw new Error("core manifest identity is malformed");
  }
  if (
    nativeManifest.contractId !== "sytui.native.slice" ||
    typeof nativeManifest.revision !== "string" ||
    typeof nativeManifest.specRevision !== "string" ||
    nativeManifest.hashAlgorithm !== "sha256" ||
    typeof nativeManifest.manifestDigest !== "string"
  ) {
    throw new Error("native slice manifest identity is malformed");
  }
  if (nativeManifest.specRevision !== coreManifest.revision) {
    throw new Error("native slice and core manifest revisions disagree");
  }
  if (sha256CanonicalWithoutDigest(coreManifest) !== coreManifest.manifestDigest) {
    throw new Error("core manifest digest is stale");
  }
  if (sha256CanonicalWithoutDigest(nativeManifest) !== nativeManifest.manifestDigest) {
    throw new Error("native slice manifest digest is stale");
  }
  for (const key of [
    "protocolRevision",
    "mutationMagic",
    "eventMagic",
    "mutationTags",
    "eventTags",
    "limits",
    "vectors",
    "fuzzSeeds",
  ]) {
    if (!(key in nativeManifest)) throw new Error(`native slice manifest is missing ${key}`);
  }
}

function createMetadata(coreManifest, nativeManifest) {
  const protocol = {
    eventMagic: nativeManifest.eventMagic,
    eventTags: nativeManifest.eventTags,
    limits: nativeManifest.limits,
    mutationMagic: nativeManifest.mutationMagic,
    mutationTags: nativeManifest.mutationTags,
    protocolRevision: nativeManifest.protocolRevision,
  };
  return sortJson({
    generatorRevision: "0.1",
    source: {
      core: {
        contractId: coreManifest.contractId,
        hashAlgorithm: coreManifest.hashAlgorithm,
        manifestDigest: coreManifest.manifestDigest,
        revision: coreManifest.revision,
      },
      native: {
        contractId: nativeManifest.contractId,
        hashAlgorithm: nativeManifest.hashAlgorithm,
        manifestDigest: nativeManifest.manifestDigest,
        revision: nativeManifest.revision,
        specRevision: nativeManifest.specRevision,
      },
    },
    protocol,
    compatibility: {
      fuzzSeeds: nativeManifest.fuzzSeeds,
      vectors: nativeManifest.vectors,
    },
  });
}

function renderTypeScript(metadata) {
  const protocol = metadata.protocol;
  const mutationTags = protocol.mutationTags;
  const eventTags = protocol.eventTags;
  const mutationTagValues = Object.entries(mutationTags)
    .toSorted((left, right) => left[1] - right[1])
    .map(([, value]) => value);
  const eventTagValues = Object.entries(eventTags)
    .toSorted((left, right) => left[1] - right[1])
    .map(([, value]) => value);
  const mutationMagic = bytesFromHex(protocol.mutationMagic);
  const eventMagic = bytesFromHex(protocol.eventMagic);
  return `/* This file is generated by scripts/generate-wire-artifacts.mjs. */

export const NATIVE_WIRE_METADATA = ${renderFrozen(metadata, 0)};
export type NativeWireMetadata = typeof NATIVE_WIRE_METADATA;

export const NATIVE_WIRE_CORE_CONTRACT_ID = NATIVE_WIRE_METADATA.source.core.contractId;
export const NATIVE_WIRE_CORE_REVISION = NATIVE_WIRE_METADATA.source.core.revision;
export const NATIVE_WIRE_CORE_MANIFEST_DIGEST = NATIVE_WIRE_METADATA.source.core.manifestDigest;
export const NATIVE_WIRE_CONTRACT_ID = NATIVE_WIRE_METADATA.source.native.contractId;
export const NATIVE_WIRE_REVISION = NATIVE_WIRE_METADATA.source.native.revision;
export const NATIVE_WIRE_SPEC_REVISION = NATIVE_WIRE_METADATA.source.native.specRevision;
export const NATIVE_WIRE_MANIFEST_DIGEST = NATIVE_WIRE_METADATA.source.native.manifestDigest;
export const NATIVE_WIRE_PROTOCOL_REVISION = NATIVE_WIRE_METADATA.protocol.protocolRevision;
export const NATIVE_WIRE_MUTATION_MAGIC_HEX = NATIVE_WIRE_METADATA.protocol.mutationMagic;
export const NATIVE_WIRE_EVENT_MAGIC_HEX = NATIVE_WIRE_METADATA.protocol.eventMagic;
export const NATIVE_WIRE_MUTATION_TAGS = NATIVE_WIRE_METADATA.protocol.mutationTags;
export const NATIVE_WIRE_EVENT_TAGS = NATIVE_WIRE_METADATA.protocol.eventTags;
export const NATIVE_WIRE_LIMITS = NATIVE_WIRE_METADATA.protocol.limits;
export const NATIVE_WIRE_COMPATIBILITY_VECTORS = NATIVE_WIRE_METADATA.compatibility.vectors;
export const NATIVE_WIRE_FUZZ_SEEDS = NATIVE_WIRE_METADATA.compatibility.fuzzSeeds;
export const NATIVE_WIRE_MUTATION_MAGIC = ${renderFrozen(mutationMagic, 0)};
export const NATIVE_WIRE_EVENT_MAGIC = ${renderFrozen(eventMagic, 0)};
export const NATIVE_WIRE_MUTATION_TAG_VALUES = ${renderFrozen(mutationTagValues, 0)};
export const NATIVE_WIRE_EVENT_TAG_VALUES = ${renderFrozen(eventTagValues, 0)};

export type NativeWireCoreRevision = typeof NATIVE_WIRE_CORE_REVISION;
export type NativeWireRevision = typeof NATIVE_WIRE_REVISION;
export type NativeWireSpecRevision = typeof NATIVE_WIRE_SPEC_REVISION;
export type NativeWireProtocolRevision = typeof NATIVE_WIRE_PROTOCOL_REVISION;
export type NativeWireMutationName = keyof typeof NATIVE_WIRE_MUTATION_TAGS;
export type NativeWireEventName = keyof typeof NATIVE_WIRE_EVENT_TAGS;
export type NativeWireLimitName = keyof typeof NATIVE_WIRE_LIMITS;
export type NativeWireCompatibilityVector =
  (typeof NATIVE_WIRE_COMPATIBILITY_VECTORS)[number];
export type NativeWireVectorId = (typeof NATIVE_WIRE_COMPATIBILITY_VECTORS)[number]["id"];
`;
}

function renderPython(metadata) {
  return `# This file is generated by scripts/generate-wire-artifacts.mjs.\n\nfrom typing import Final\n\nNATIVE_WIRE_METADATA: Final = ${renderPythonValue(metadata, 0)}\nNATIVE_WIRE_CORE_CONTRACT_ID: Final = NATIVE_WIRE_METADATA["source"]["core"]["contractId"]\nNATIVE_WIRE_CORE_REVISION: Final = NATIVE_WIRE_METADATA["source"]["core"]["revision"]\nNATIVE_WIRE_CORE_MANIFEST_DIGEST: Final = NATIVE_WIRE_METADATA["source"]["core"]["manifestDigest"]\nNATIVE_WIRE_CONTRACT_ID: Final = NATIVE_WIRE_METADATA["source"]["native"]["contractId"]\nNATIVE_WIRE_REVISION: Final = NATIVE_WIRE_METADATA["source"]["native"]["revision"]\nNATIVE_WIRE_SPEC_REVISION: Final = NATIVE_WIRE_METADATA["source"]["native"]["specRevision"]\nNATIVE_WIRE_MANIFEST_DIGEST: Final = NATIVE_WIRE_METADATA["source"]["native"]["manifestDigest"]\nNATIVE_WIRE_PROTOCOL_REVISION: Final = NATIVE_WIRE_METADATA["protocol"]["protocolRevision"]\nNATIVE_WIRE_MUTATION_MAGIC_HEX: Final = NATIVE_WIRE_METADATA["protocol"]["mutationMagic"]\nNATIVE_WIRE_EVENT_MAGIC_HEX: Final = NATIVE_WIRE_METADATA["protocol"]["eventMagic"]\nNATIVE_WIRE_MUTATION_TAGS: Final = NATIVE_WIRE_METADATA["protocol"]["mutationTags"]\nNATIVE_WIRE_EVENT_TAGS: Final = NATIVE_WIRE_METADATA["protocol"]["eventTags"]\nNATIVE_WIRE_LIMITS: Final = NATIVE_WIRE_METADATA["protocol"]["limits"]\nNATIVE_WIRE_COMPATIBILITY_VECTORS: Final = NATIVE_WIRE_METADATA["compatibility"]["vectors"]\nNATIVE_WIRE_FUZZ_SEEDS: Final = NATIVE_WIRE_METADATA["compatibility"]["fuzzSeeds"]\nNATIVE_WIRE_MUTATION_MAGIC: Final = bytes.fromhex(NATIVE_WIRE_MUTATION_MAGIC_HEX)\nNATIVE_WIRE_EVENT_MAGIC: Final = bytes.fromhex(NATIVE_WIRE_EVENT_MAGIC_HEX)\n`;
}

function renderPythonValue(value, indent) {
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const childIndent = indent + 2;
    const children = value
      .map((child) => `${" ".repeat(childIndent)}${renderPythonValue(child, childIndent)}`)
      .join(",\n");
    return `[\n${children},\n${" ".repeat(indent)}]`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    const childIndent = indent + 2;
    const children = entries
      .map(
        ([key, child]) =>
          `${" ".repeat(childIndent)}${JSON.stringify(key)}: ${renderPythonValue(child, childIndent)}`,
      )
      .join(",\n");
    return `{\n${children},\n${" ".repeat(indent)}}`;
  }
  if (value === null) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  return JSON.stringify(value);
}

function renderGo(metadata) {
  const protocol = metadata.protocol;
  const mutationNames = Object.entries(protocol.mutationTags).toSorted(
    (left, right) => left[1] - right[1],
  );
  const eventNames = Object.entries(protocol.eventTags).toSorted(
    (left, right) => left[1] - right[1],
  );
  const mutationConstants = mutationNames
    .map(([name, value]) => {
      const identifier = goName(name);
      return identifier === "CallbackToken"
        ? `\tMutationTagCallback = ${value}\n\tMutationTagCallbackToken = MutationTagCallback`
        : `\tMutationTag${identifier} = ${value}`;
    })
    .join("\n");
  const eventConstants = eventNames
    .map(([name, value]) => `\tEventTag${goName(name)} byte = ${value}`)
    .join("\n");
  const mutationMagic = String.fromCharCode(...bytesFromHex(protocol.mutationMagic));
  const eventMagic = String.fromCharCode(...bytesFromHex(protocol.eventMagic));
  return `// Code generated by scripts/generate-wire-artifacts.mjs; DO NOT EDIT.
package sytui

const (
\tMutationMagic       = ${JSON.stringify(mutationMagic)}
\tEventMagic          = ${JSON.stringify(eventMagic)}
\tMutationHeaderBytes = 4 + 2 + 2 + 2
\tEventHeaderBytes    = 4 + 2 + 2 + 2
\tOptionAbsent        byte = 0
\tOptionPresent       byte = 1

\tProtocolMajor = ${protocol.protocolRevision.major}
\tProtocolMinor = ${protocol.protocolRevision.minor}

${mutationConstants}

\tNativeWireMaxBatchBytes      = ${protocol.limits.maxBatchBytes}
\tNativeWireMaxRecords         = ${protocol.limits.maxRecords}
\tNativeWireMaxTextBytes       = ${protocol.limits.maxTextBytes}
\tNativeWireMaxMediaBytes      = ${protocol.limits.maxMediaBytes}
\tNativeWireMaxMediaBatchBytes = ${protocol.limits.maxMediaBatchBytes}
\tNativeWireMaxEventBytes      = ${protocol.limits.maxEventBytes}
\tNativeWireMaxDiagnosticBytes = ${protocol.limits.maxDiagnosticBytes}
\tNativeWireMaxPendingCommits  = ${protocol.limits.maxPendingCommits}
\tMaxMutationRecords           = NativeWireMaxRecords
\tMaxMutationText              = NativeWireMaxTextBytes
)

const (
${eventConstants}
\tNativeWireRevision       = ${JSON.stringify(metadata.source.native.revision)}
\tNativeSpecRevision       = ${JSON.stringify(metadata.source.native.specRevision)}
\tNativeWireManifestDigest = ${JSON.stringify(metadata.source.native.manifestDigest)}
)

var NativeProtocolVersion = Version{Major: ProtocolMajor, Minor: ProtocolMinor}
`;
}

function goName(name) {
  return name
    .split(/(?=[A-Z])/u)
    .map((part) => (part.length === 0 ? part : part[0].toUpperCase() + part.slice(1)))
    .join("");
}

function renderFrozen(value, indent) {
  if (Array.isArray(value)) {
    if (value.length === 0) return "Object.freeze([] as const)";
    const childIndent = indent + 2;
    const children = value
      .map((child) => `${" ".repeat(childIndent)}${renderFrozen(child, childIndent)}`)
      .join(",\n");
    return `Object.freeze([\n${children},\n${" ".repeat(indent)}] as const)`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return "Object.freeze({} as const)";
    const childIndent = indent + 2;
    const children = entries
      .map(
        ([key, child]) =>
          `${" ".repeat(childIndent)}${JSON.stringify(key)}: ${renderFrozen(child, childIndent)}`,
      )
      .join(",\n");
    return `Object.freeze({\n${children},\n${" ".repeat(indent)}} as const)`;
  }
  return JSON.stringify(value);
}

function formatGenerated(...paths) {
  const packageJson = readJson(resolve(repositoryRoot, "node_modules/oxfmt/package.json"), "oxfmt");
  const formatterBin =
    typeof packageJson.bin === "string" ? packageJson.bin : packageJson.bin?.oxfmt;
  if (typeof formatterBin !== "string") throw new Error("oxfmt package does not declare its CLI");
  const formatterCli = resolve(
    dirname(resolve(repositoryRoot, "node_modules/oxfmt/package.json")),
    formatterBin,
  );
  const goPath = paths.find((path) => path.endsWith(".go"));
  const formatterPaths = paths.filter((path) => !path.endsWith(".go"));
  if (formatterPaths.length > 0) {
    execFileSync(
      process.execPath,
      [
        formatterCli,
        "--config",
        resolve(repositoryRoot, ".oxfmtrc.json"),
        "--write",
        ...formatterPaths,
      ],
      { cwd: repositoryRoot, stdio: "inherit" },
    );
  }
  if (goPath !== undefined) execFileSync("gofmt", ["-w", goPath], { cwd: repositoryRoot });
}

function assertFresh(generatedPath, checkedPath, label) {
  const generated = readFileSync(generatedPath, "utf8");
  const checked = readFileSync(checkedPath, "utf8");
  if (generated !== checked) {
    throw new Error(`${label} is stale; run npm --prefix packages/sytui-spec run wire:update`);
  }
}

function bytesFromHex(value) {
  if (typeof value !== "string" || value.length % 2 !== 0 || !/^[0-9a-f]+$/u.test(value)) {
    throw new Error("wire magic must be lowercase hexadecimal");
  }
  const bytes = [];
  for (let index = 0; index < value.length; index += 2) {
    bytes.push(Number.parseInt(value.slice(index, index + 2), 16));
  }
  return bytes;
}

function sha256CanonicalWithoutDigest(value) {
  if (!isRecord(value)) throw new Error("manifest must be an object");
  const { manifestDigest: _manifestDigest, ...payload } = value;
  return sha256(serializeCanonicalJson(payload));
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function prettyJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function sortJson(value) {
  if (Array.isArray(value)) return value.map(sortJson);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted(compareUtf16)
        .map((key) => [key, sortJson(value[key])]),
    );
  }
  return value;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function compareUtf16(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
