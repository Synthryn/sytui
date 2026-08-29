import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const REVISION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const EXTENSION_IDENTIFIER_PATTERN = /^[A-Za-z_$][\w$]*$/u;
const MAX_EXTENSION_SOURCE_BYTES = 64 * 1024;
const CORE_SPEC_MANIFEST = "spec/sytui/manifest.json";
const CORE_SPEC_LEDGER = "spec/sytui/revision-ledger.json";
const NATIVE_SPEC_MANIFEST = "spec/sytui/native-slice-manifest.json";
const NATIVE_SPEC_LEDGER = "spec/sytui/native-revision-ledger.json";
const EXTENSION_API_SOURCE = "packages/sytui-extension-sdk/src/extension-api.ts";
const RELEASE_EXTENSION_API = Object.freeze({
  version: "0.4",
  range: ">=0.4 <0.5",
});

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJson(path, label, root) {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    throw new Error(`release ${label} is missing: ${relative(root, path)}`, { cause: error });
  }
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.size === 0) {
    throw new Error(`release ${label} is not a regular file: ${relative(root, path)}`);
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`release ${label} is not valid JSON: ${relative(root, path)}`, {
      cause: error,
    });
  }
}

function canonicalJson(value) {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).toSorted();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  throw new Error("release contract manifest contains a non-JSON value");
}

function manifestDigest(manifest) {
  if (!isRecord(manifest) || typeof manifest.manifestDigest !== "string") {
    throw new Error("release contract manifest digest is missing");
  }
  const { manifestDigest: _manifestDigest, ...payload } = manifest;
  return createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex");
}

function assertSha256Digest(value, label) {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new Error(`release ${label} is not a sha256 digest`);
  }
}

function assertRevision(value, label) {
  if (typeof value !== "string" || !REVISION_PATTERN.test(value)) {
    throw new Error(`release ${label} revision is invalid`);
  }
}

function assertManifestLedger(root, manifest, ledgerPath, label) {
  const ledger = readJson(join(root, ledgerPath), `${label} revision ledger`, root);
  if (
    !isRecord(ledger) ||
    ledger.ledgerRevision !== manifest.revision ||
    ledger.hashAlgorithm !== "sha256" ||
    !Array.isArray(ledger.entries)
  ) {
    throw new Error(`release ${label} revision ledger is stale`);
  }
  assertRevision(ledger.ledgerRevision, `${label} revision ledger`);
  const identities = new Set();
  for (const entry of ledger.entries) {
    if (
      !isRecord(entry) ||
      typeof entry.contractId !== "string" ||
      typeof entry.revision !== "string" ||
      typeof entry.manifestDigest !== "string"
    ) {
      throw new Error(`release ${label} revision ledger is malformed`);
    }
    assertRevision(entry.revision, `${label} revision ledger entry`);
    assertSha256Digest(entry.manifestDigest, `${label} revision ledger entry`);
    const identity = `${entry.contractId}:${entry.revision}`;
    if (identities.has(identity)) {
      throw new Error(`release ${label} revision ledger has duplicate entries`);
    }
    identities.add(identity);
  }
  const matches = ledger.entries.filter(
    (entry) => entry.contractId === manifest.contractId && entry.revision === manifest.revision,
  );
  if (matches.length !== 1 || matches[0]?.manifestDigest !== manifest.manifestDigest) {
    throw new Error(`release ${label} manifest is not in the trusted revision ledger`);
  }
}

function canonicalManifest(root, metadataRecord, expectedPath, label, expectedContractId) {
  if (!isRecord(metadataRecord)) throw new Error(`release ${label} metadata is malformed`);
  if (metadataRecord.id !== expectedContractId) {
    throw new Error(`release ${label} metadata identity is stale`);
  }
  if (metadataRecord.manifest !== expectedPath) {
    throw new Error(`release ${label} manifest path is not ${expectedPath}`);
  }
  assertSha256Digest(metadataRecord.manifestDigest, `${label} metadata manifest digest`);
  const manifest = readJson(join(root, expectedPath), `${label} manifest`, root);
  if (!isRecord(manifest)) throw new Error(`release ${label} manifest is malformed`);
  assertSha256Digest(manifest.manifestDigest, `${label} manifest digest`);
  if (manifest.manifestDigest !== metadataRecord.manifestDigest) {
    throw new Error(`release ${label} manifest digest is not in lockstep`);
  }
  if (manifestDigest(manifest) !== manifest.manifestDigest) {
    throw new Error(`release ${label} manifest digest is invalid`);
  }
  if (manifest.contractId !== expectedContractId || manifest.hashAlgorithm !== "sha256") {
    throw new Error(`release ${label} manifest identity is stale`);
  }
  assertRevision(manifest.revision, `${label} manifest`);
  assertManifestLedger(
    root,
    manifest,
    label === "core" ? CORE_SPEC_LEDGER : NATIVE_SPEC_LEDGER,
    label,
  );
  return manifest;
}

export function assertReleaseSpecContracts(root, metadata) {
  const core = canonicalManifest(root, metadata.contract, CORE_SPEC_MANIFEST, "core", "sytui.core");
  if (metadata.contract.revision !== core.revision) {
    throw new Error("release core manifest revision is not in lockstep");
  }

  const native = canonicalManifest(
    root,
    metadata.nativeContract,
    NATIVE_SPEC_MANIFEST,
    "native",
    "sytui.native.slice",
  );
  if (
    metadata.nativeContract.revision !== native.revision ||
    metadata.nativeContract.specRevision !== native.specRevision ||
    metadata.nativeContract.protocolRevision === undefined ||
    canonicalJson(metadata.nativeContract.protocolRevision) !==
      canonicalJson(native.protocolRevision)
  ) {
    throw new Error("release native manifest revision is not in lockstep");
  }
  if (native.specRevision !== core.revision) {
    throw new Error("release native manifest is bound to a different core revision");
  }
  return Object.freeze({ core, native });
}

function extensionApiDeclarations(source) {
  const declarations = new Map();
  const declarationPattern =
    /^\s*export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:(?:(["'])([^"'\\\r\n]+)\2)|([A-Za-z_$][\w$]*))\s*(?:as\s+const\s*)?;\s*$/gmu;
  for (const match of source.matchAll(declarationPattern)) {
    const name = match[1];
    const literal = match[3];
    const alias = match[4];
    if (name === undefined || declarations.has(name)) {
      throw new Error("release extension API declarations are duplicated or malformed");
    }
    if (literal === undefined && alias === undefined) {
      throw new Error("release extension API declarations are malformed");
    }
    declarations.set(name, Object.freeze({ literal, alias }));
  }
  return declarations;
}

function extensionApiConstant(declarations, name, resolving = new Set()) {
  if (!EXTENSION_IDENTIFIER_PATTERN.test(name) || resolving.has(name)) return undefined;
  const declaration = declarations.get(name);
  if (declaration === undefined) return undefined;
  if (declaration.literal !== undefined) return declaration.literal;
  if (declaration.alias === undefined) return undefined;
  resolving.add(name);
  const value = extensionApiConstant(declarations, declaration.alias, resolving);
  resolving.delete(name);
  return value;
}

export function assertExtensionApiContract(root) {
  const path = join(root, EXTENSION_API_SOURCE);
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    throw new Error(`release extension API source is missing: ${EXTENSION_API_SOURCE}`, {
      cause: error,
    });
  }
  if (metadata.isSymbolicLink() || !metadata.isFile() || metadata.size === 0) {
    throw new Error(`release extension API source is not a regular file: ${EXTENSION_API_SOURCE}`);
  }
  if (metadata.size > MAX_EXTENSION_SOURCE_BYTES) {
    throw new Error(
      `release extension API source exceeds ${String(MAX_EXTENSION_SOURCE_BYTES)} bytes`,
    );
  }
  const source = readFileSync(path, "utf8");
  const declarations = extensionApiDeclarations(source);
  const values = Object.fromEntries(
    [
      "SYTUI_EXTENSION_API_VERSION",
      "SYTUI_EXTENSION_API_RANGE",
      "EXTENSION_API_VERSION",
      "EXTENSION_API_RANGE",
    ].map((name) => [name, extensionApiConstant(declarations, name)]),
  );
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) throw new Error(`release extension API constant is missing: ${name}`);
  }
  if (
    values.SYTUI_EXTENSION_API_VERSION !== RELEASE_EXTENSION_API.version ||
    values.EXTENSION_API_VERSION !== RELEASE_EXTENSION_API.version ||
    values.SYTUI_EXTENSION_API_RANGE !== RELEASE_EXTENSION_API.range ||
    values.EXTENSION_API_RANGE !== RELEASE_EXTENSION_API.range
  ) {
    throw new Error("release extension API version or range is not canonical");
  }
  const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
  const rangePattern = /^(>=|<=|>|<|=)?(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
  if (!versionPattern.test(values.SYTUI_EXTENSION_API_VERSION)) {
    throw new Error("release extension API version is invalid");
  }
  const terms = values.SYTUI_EXTENSION_API_RANGE.trim().split(/\s+/u);
  if (terms.length < 2 || terms.some((term) => !rangePattern.test(term))) {
    throw new Error("release extension API range is invalid");
  }
}
