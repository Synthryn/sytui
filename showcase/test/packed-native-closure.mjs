import { createHash } from "node:crypto";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { assertNativeAggregateCandidate } from "../../scripts/release/release-check.mjs";
import { writeAggregateCandidate } from "../../scripts/release/release-check-fixture-aggregate.mjs";
import {
  nativeBuildInputRecords,
  sourceTreeSha256 as sourceTreeDigest,
} from "../../packages/sytui/scripts/native-provenance.mjs";
import {
  assertExactNativeClosureEntries,
  assertPathWithin,
  resolveNativeHostCell,
} from "./packed-consumer-contract.mjs";

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function assertExactNativeClosure(exportRoot) {
  const packageRoot = path.join(exportRoot, "packages/sytui");
  const nativeRoot = path.join(exportRoot, "packages/sytui/dist/native");
  const manifest = JSON.parse(await readFile(path.join(nativeRoot, "manifest.json"), "utf8"));
  const expected = new Set(["manifest.json", "checksums.json", "provenance.json"]);
  for (const record of manifest.artifacts ?? []) {
    if (record?.available !== true) continue;
    if (record.artifact === manifest.compatibilityArtifact) {
      expected.add("provenance-attestation.json");
    }
    for (const relativePath of [record.artifact, record.attestation, `${record.artifact}.sha256`]) {
      const absolutePath = assertPathWithin(
        packageRoot,
        path.resolve(packageRoot, relativePath),
        "native closure",
      );
      expected.add(path.relative(nativeRoot, absolutePath).split(path.sep).join("/"));
    }
  }
  const entries = await readdir(nativeRoot, { withFileTypes: true });
  const actual = new Set();
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) {
      throw new Error(`packed external consumer native closure entry is not a file: ${entry.name}`);
    }
    actual.add(entry.name);
  }
  assertExactNativeClosureEntries(actual, expected);
}

export function jsonEqual(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function assertNativeCellRecords(records, cells, label) {
  if (!Array.isArray(records)) throw new Error(`packed external consumer ${label} are missing`);
  const byCell = new Map();
  for (const record of records) {
    if (record === null || typeof record !== "object" || Array.isArray(record)) {
      throw new Error(`packed external consumer ${label} are malformed`);
    }
    if (typeof record.cell !== "string" || byCell.has(record.cell)) {
      throw new Error(`packed external consumer ${label} are malformed or duplicated`);
    }
    byCell.set(record.cell, record);
  }
  if (byCell.size !== cells.length || cells.some((cell) => !byCell.has(cell.id))) {
    throw new Error(`packed external consumer ${label} do not describe every configured cell`);
  }
  for (const cell of cells) {
    const record = byCell.get(cell.id);
    if (
      record.target !== cell.target ||
      record.artifact !== cell.artifact ||
      record.attestation !== cell.attestation ||
      typeof record.available !== "boolean"
    ) {
      throw new Error(`packed external consumer ${label} disagree with configured cell ${cell.id}`);
    }
    if (record.available) {
      if (!/^[a-f0-9]{64}$/u.test(record.sha256) || !Number.isSafeInteger(record.bytes)) {
        throw new Error(
          `packed external consumer ${label} has an invalid available cell ${cell.id}`,
        );
      }
    } else if (record.sha256 !== null || record.bytes !== null) {
      throw new Error(
        `packed external consumer ${label} disabled cell ${cell.id} has artifact data`,
      );
    }
  }
  return byCell;
}

export async function assertNativeMetadata(exportRoot) {
  const hostRoot = path.join(exportRoot, "packages/sytui");
  const nativeRoot = path.join(hostRoot, "dist/native");
  const config = JSON.parse(await readFile(path.join(hostRoot, "native-artifacts.json"), "utf8"));
  const manifest = JSON.parse(await readFile(path.join(nativeRoot, "manifest.json"), "utf8"));
  const checksums = JSON.parse(await readFile(path.join(nativeRoot, "checksums.json"), "utf8"));
  const provenance = JSON.parse(await readFile(path.join(nativeRoot, "provenance.json"), "utf8"));
  const schema = JSON.parse(
    await readFile(path.join(hostRoot, "native-provenance-schema.json"), "utf8"),
  );
  if (
    manifest.schemaVersion !== config.schemaVersion ||
    manifest.packageName !== config.packageName ||
    manifest.crate !== config.crate ||
    manifest.runtimeAbi !== config.runtimeAbi ||
    manifest.artifactDirectory !== config.artifactDirectory ||
    manifest.compatibilityArtifact !== config.compatibilityArtifact ||
    !jsonEqual(manifest.install, config.install) ||
    !jsonEqual(manifest.cells, config.cells)
  ) {
    throw new Error("packed external consumer native manifest identity is stale");
  }
  if (
    checksums.schemaVersion !== config.schemaVersion ||
    checksums.algorithm !== "sha256" ||
    provenance.schemaVersion !== schema.buildProvenanceSchemaVersion ||
    provenance.packageName !== config.packageName ||
    provenance.crate !== config.crate ||
    provenance.runtimeAbi !== config.runtimeAbi
  ) {
    throw new Error("packed external consumer native metadata identity is stale");
  }
  const manifestRecords = assertNativeCellRecords(
    manifest.artifacts,
    config.cells,
    "native manifest records",
  );
  const checksumRecords = assertNativeCellRecords(
    checksums.cells,
    config.cells,
    "native checksum records",
  );
  const expectedChecksums = new Map();
  for (const cell of config.cells) {
    const manifestRecord = manifestRecords.get(cell.id);
    const checksumRecord = checksumRecords.get(cell.id);
    if (!jsonEqual(manifestRecord, checksumRecord)) {
      throw new Error(`packed external consumer native checksum record disagrees for ${cell.id}`);
    }
    if (manifestRecord.available) {
      expectedChecksums.set(manifestRecord.artifact, {
        path: manifestRecord.artifact,
        sha256: manifestRecord.sha256,
        bytes: manifestRecord.bytes,
      });
    }
  }
  if (
    !Array.isArray(checksums.artifacts) ||
    checksums.artifacts.length !== expectedChecksums.size
  ) {
    throw new Error("packed external consumer native artifact checksums are incomplete");
  }
  for (const checksum of checksums.artifacts) {
    const expected = expectedChecksums.get(checksum?.path);
    if (expected === undefined || !jsonEqual(checksum, expected)) {
      throw new Error("packed external consumer native artifact checksums are stale");
    }
  }
  const aggregate = manifest.aggregate === true;
  if ((provenance.aggregate === true) !== aggregate) {
    throw new Error("packed external consumer native aggregate metadata disagrees");
  }
  if (!aggregate) {
    resolveNativeHostCell({
      cells: config.cells,
      records: manifestRecords,
      manifest,
      provenance,
    });
  }
  if (aggregate) {
    const declaredIds = new Set(config.cells.map((cell) => cell.id));
    const required = config.requiredReleaseCells;
    if (
      !Array.isArray(required) ||
      required.length === 0 ||
      required.length > declaredIds.size ||
      new Set(required).size !== required.length ||
      required.some((id) => typeof id !== "string" || !declaredIds.has(id))
    ) {
      throw new Error(
        "packed external consumer required release cells are missing, unknown or duplicated",
      );
    }
    if (required.some((id) => manifestRecords.get(id)?.available !== true)) {
      throw new Error("packed external consumer native aggregate has unavailable required cells");
    }
    const availableIds = new Set(
      config.cells
        .filter((cell) => manifestRecords.get(cell.id)?.available === true)
        .map((cell) => cell.id),
    );
    const provenanceIds = Array.isArray(provenance.cells)
      ? provenance.cells.map((cell) => cell?.cell)
      : [];
    if (
      provenanceIds.length !== availableIds.size ||
      new Set(provenanceIds).size !== provenanceIds.length ||
      provenanceIds.some((id) => !availableIds.has(id))
    ) {
      throw new Error("packed external consumer native aggregate provenance is incomplete");
    }
  } else if (Array.isArray(provenance.cells)) {
    throw new Error("packed external consumer native non-aggregate provenance is malformed");
  }
  return { config, manifest, manifestRecords };
}

export async function replaceJsonFile(pathname, value) {
  await rm(pathname, { force: true });
  await writeFile(pathname, `${JSON.stringify(value, null, 2)}\n`);
}

export async function prepareAuthenticAggregateCandidate(exportRoot, sourceRevision) {
  const hostRoot = path.join(exportRoot, "packages/sytui");
  const nativeRoot = path.join(hostRoot, "dist/native");
  const config = JSON.parse(await readFile(path.join(hostRoot, "native-artifacts.json"), "utf8"));
  const manifest = JSON.parse(await readFile(path.join(nativeRoot, "manifest.json"), "utf8"));
  const available = manifest.artifacts?.find((record) => record?.available === true);
  const hostCell = config.cells?.find((cell) => cell?.id === available?.cell);
  const nonHost = config.cells?.find((cell) => cell?.id !== hostCell?.id);
  if (available === undefined || hostCell === undefined || nonHost === undefined) {
    throw new Error("packed external consumer test has no distinct host and non-host cells");
  }
  if (hostCell.id === nonHost.id) {
    throw new Error("packed external consumer test selected the host cell as non-host");
  }

  await rm(nativeRoot, { force: true, recursive: true });
  writeAggregateCandidate(exportRoot, {
    nativeBuildInputs: nativeBuildInputRecords(exportRoot),
    sourceRevision,
    sourceTreeSha256: sourceTreeDigest(exportRoot),
  });
  await rm(nativeRoot, { force: true, recursive: true });

  const buildNative = await import(
    pathToFileURL(path.join(exportRoot, "packages/sytui/scripts/build-native.mjs")).href
  );
  await buildNative.aggregateNativeBuild(path.join(hostRoot, ".native-cells"));
  assertNativeAggregateCandidate(exportRoot);
  return path.join(hostRoot, nonHost.artifact);
}

export async function verifyExportedNativeClosure(exportRoot, sourceRevision) {
  const provenance = await import(
    pathToFileURL(path.join(exportRoot, "packages/sytui/scripts/native-provenance.mjs")).href
  );
  const hostRoot = path.join(exportRoot, "packages/sytui");
  const { manifestRecords } = await assertNativeMetadata(exportRoot);
  const config = JSON.parse(await readFile(path.join(hostRoot, "native-artifacts.json"), "utf8"));
  const sourceTreeSha256 = provenance.sourceTreeSha256(exportRoot);
  for (const record of manifestRecords.values()) {
    if (record.available !== true) continue;
    const cell = config.cells?.find((candidate) => candidate?.id === record.cell);
    if (cell === undefined) {
      throw new Error(
        `packed external consumer native manifest has no config cell: ${record.cell}`,
      );
    }
    provenance.assertNativeArtifactAttestation({
      artifactPath: path.join(hostRoot, cell.artifact),
      artifactRelativePath: cell.artifact,
      metadataPath: path.join(hostRoot, cell.attestation),
      expectedCell: cell,
      expectedTarget: provenance.cellTargetDescriptor(cell),
      expectedSourceRevision: sourceRevision,
      expectedSourceTreeSha256: sourceTreeSha256,
      buildInputRoot: exportRoot,
    });
  }
  await assertExactNativeClosure(exportRoot);
}

export function testMutation() {
  const mutation = process.env.SYTUI_TEST_PACKED_MUTATION?.trim();
  return mutation === undefined || mutation === "" ? undefined : mutation;
}

export async function applyNativePipelineMutation(exportRoot, sourceRevision) {
  const mutation = testMutation();
  if (mutation === undefined || !mutation.startsWith("native-")) return;
  const hostRoot = path.join(exportRoot, "packages/sytui");
  const nativeRoot = path.join(hostRoot, "dist/native");
  const config = JSON.parse(await readFile(path.join(hostRoot, "native-artifacts.json"), "utf8"));
  const manifest = JSON.parse(await readFile(path.join(nativeRoot, "manifest.json"), "utf8"));
  const available = manifest.artifacts?.find((record) => record?.available === true);
  const hostCell = config.cells?.find((cell) => cell?.id === available?.cell);
  if (available === undefined || hostCell === undefined) {
    throw new Error("packed external consumer test mutation has no available host cell");
  }
  if (mutation === "native-host-corrupt") {
    const artifactPath = path.join(hostRoot, hostCell.artifact);
    await rm(artifactPath, { force: true });
    await writeFile(artifactPath, Buffer.from("corrupt"));
    return;
  }
  if (mutation === "native-host-missing") {
    await rm(path.join(hostRoot, hostCell.artifact), { force: true });
    return;
  }
  if (mutation === "native-host-extra") {
    await writeFile(path.join(nativeRoot, "forged-host.node"), Buffer.from("forged"));
    return;
  }
  if (mutation === "native-host-disabled") {
    const manifestPath = path.join(nativeRoot, "manifest.json");
    const checksumsPath = path.join(nativeRoot, "checksums.json");
    const disabledManifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const disabledChecksums = JSON.parse(await readFile(checksumsPath, "utf8"));
    disabledManifest.artifacts = disabledManifest.artifacts.map((record) =>
      record?.cell === hostCell.id
        ? { ...record, available: false, sha256: null, bytes: null }
        : record,
    );
    disabledChecksums.cells = disabledChecksums.cells.map((record) =>
      record?.cell === hostCell.id
        ? { ...record, available: false, sha256: null, bytes: null }
        : record,
    );
    disabledChecksums.artifacts = disabledChecksums.artifacts.filter(
      (record) => record?.path !== hostCell.artifact,
    );
    await replaceJsonFile(manifestPath, disabledManifest);
    await replaceJsonFile(checksumsPath, disabledChecksums);
    return;
  }
  const nonHost = config.cells?.find((cell) => cell?.id !== hostCell.id);
  if (nonHost === undefined)
    throw new Error("packed external consumer test mutation has no non-host cell");
  if (mutation === "native-nonhost-extra") {
    const nonHostRecord = manifest.artifacts?.find((record) => record?.cell === nonHost.id);
    if (nonHostRecord === undefined || nonHostRecord.available === true) {
      throw new Error(
        `packed external consumer test mutation requires an unavailable non-host cell: ${nonHost.id}`,
      );
    }
    await writeFile(path.join(hostRoot, nonHost.artifact), Buffer.from("forged"));
    return;
  }
  const artifactPath = await prepareAuthenticAggregateCandidate(exportRoot, sourceRevision);
  if (mutation === "native-nonhost-missing") {
    await rm(artifactPath, { force: true });
    return;
  }
  if (mutation === "native-nonhost-corrupt") {
    await rm(artifactPath, { force: true });
    await writeFile(artifactPath, Buffer.from("corrupt"));
    return;
  }
  throw new Error(`packed external consumer test mutation is unsupported: ${mutation}`);
}
