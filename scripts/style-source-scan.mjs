import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const contractSource = readFileSync(
  new URL("../spec/sytui/style-source-scan.json", import.meta.url),
  "utf8",
);
assertUniqueJsonKeys(contractSource);
const SOURCE_SCAN_CONTRACT = JSON.parse(contractSource);
const { manifestDigest, ...contractPayload } = SOURCE_SCAN_CONTRACT;
if (
  SOURCE_SCAN_CONTRACT.revision !== "0.3" ||
  manifestDigest !== "bafcfd74e205b3c941c144daeef3dcc91ec2bf6d496a5d0d7ba161e931189588" ||
  createHash("sha256").update(canonicalJson(contractPayload)).digest("hex") !== manifestDigest
)
  throw new Error("style source scan contract digest or revision is incompatible");

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

export const SELECTED_PROFILE = "sdk-style-v1";
export const GENERIC_PROFILE = "lexical-v1";

const SCAN_IDENTITY_PATTERN = /^[a-f0-9]{16}$/u;
const BUNDLE_REVISION_PATTERN = /^\d+\.\d+$/u;
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function selectedSnapshotFields(snapshot) {
  if (snapshot.version !== 3) return {};
  const {
    contractRevision,
    contractDigest,
    selection,
    implementationIdentity,
    coverage,
    work,
    rejectedFiles,
  } = snapshot;
  return {
    contractRevision,
    contractDigest,
    selection,
    implementationIdentity,
    coverage,
    work,
    rejectedFiles,
  };
}

function exactKeys(value, required, optional = []) {
  if (
    !isRecord(value) ||
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))
  ) {
    throw new Error("selected style scan fields are invalid");
  }
}

function boundedCount(value, maximum) {
  return Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}
function hexIdentity(value, zero = false) {
  return (
    typeof value === "string" &&
    SCAN_IDENTITY_PATTERN.test(value) &&
    (zero || value !== "0000000000000000")
  );
}
function sourcePath(value) {
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    Buffer.byteLength(value) <= 4096 &&
    value.length > 0 &&
    !value.includes("\\") &&
    !value.includes("\0") &&
    !value.startsWith("/") &&
    !/^[A-Za-z]:/u.test(value) &&
    value.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}
function boundedSpan(value, bytes) {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    boundedCount(value[0], bytes) &&
    boundedCount(value[1], bytes) &&
    value[0] <= value[1]
  );
}
function sortedPaths(values) {
  if (
    values.some(
      (value, index) =>
        index > 0 &&
        Buffer.compare(Buffer.from(values[index - 1].path), Buffer.from(value.path)) >= 0,
    )
  )
    throw new Error("selected style scan paths are not unique and sorted");
}

export function normalizeSelectedScanManifest(
  value,
  normalizeCandidateRecords,
  normalizeDynamicSlots,
  normalizeDiagnosticRecords,
) {
  exactKeys(value, SOURCE_SCAN_CONTRACT.selectedRequiredFields);
  if (
    value.format !== "sytui.style-scan" ||
    value.version !== 3 ||
    value.contractRevision !== SOURCE_SCAN_CONTRACT.revision ||
    value.contractDigest !== SOURCE_SCAN_CONTRACT.manifestDigest
  )
    throw new Error("selected style scan contract is incompatible");
  for (const key of ["inputIdentity", "dependencyIdentity", "implementationIdentity"])
    if (!hexIdentity(value[key])) throw new Error("selected style scan identity is invalid");
  const selection = value.selection;
  exactKeys(selection, SOURCE_SCAN_CONTRACT.selectionFields);
  exactKeys(selection.themeIdentity, ["lineage", "contentRevision"]);
  const profile = SOURCE_SCAN_CONTRACT.profiles[SELECTED_PROFILE];
  if (
    selection.profile !== SELECTED_PROFILE ||
    typeof selection.catalogRevision !== "string" ||
    typeof selection.registryRevision !== "string" ||
    !BUNDLE_REVISION_PATTERN.test(selection.catalogRevision) ||
    !BUNDLE_REVISION_PATTERN.test(selection.registryRevision) ||
    !hexIdentity(selection.catalogDigest) ||
    selection.themeIdentity.lineage !== "0000000000000000" ||
    selection.themeIdentity.contentRevision !== "0000000000000000" ||
    selection.themeGeneration !== 0 ||
    selection.extensionDigest !== "0000000000000000"
  )
    throw new Error("selected style scan semantic identity is invalid");
  exactKeys(selection.limits, Object.keys(profile.limits));
  if (Object.keys(profile.limits).some((key) => selection.limits[key] !== profile.limits[key]))
    throw new Error("selected style scan limits differ");
  if (
    !Array.isArray(value.files) ||
    value.files.length > 16384 ||
    !Array.isArray(value.rejectedFiles) ||
    value.files.length + value.rejectedFiles.length > 16384
  )
    throw new Error("selected style scan file count is invalid");
  const files = value.files.map((file) => {
    exactKeys(file, ["path", "bytes", "digest"]);
    if (!sourcePath(file.path) || !boundedCount(file.bytes, 1048576) || !hexIdentity(file.digest))
      throw new Error("selected style scan file is invalid");
    return { ...file };
  });
  sortedPaths(files);
  const filesByPath = new Map(files.map((file) => [file.path, file]));
  const rejectedFiles = value.rejectedFiles.map((file) => {
    exactKeys(file, SOURCE_SCAN_CONTRACT.rejectedFileFields);
    if (
      !sourcePath(file.path) ||
      filesByPath.has(file.path) ||
      typeof file.observedBytes !== "string" ||
      !/^(0|[1-9][0-9]{0,19})$/u.test(file.observedBytes) ||
      BigInt(file.observedBytes) > 18446744073709551615n ||
      !boundedCount(file.readBytes, 1048577) ||
      !["invalid-utf8", "file-too-large"].includes(file.reason)
    )
      throw new Error("selected rejected file is invalid");
    if (
      (file.reason === "invalid-utf8" && file.readBytes > 1048576) ||
      (file.reason === "file-too-large" &&
        !(
          file.readBytes === 1048577 ||
          (file.readBytes === 0 && BigInt(file.observedBytes) > 1048576n)
        ))
    )
      throw new Error("selected rejected file observation is invalid");
    return { ...file };
  });
  sortedPaths(rejectedFiles);
  const rejectedByPath = new Map(rejectedFiles.map((file) => [file.path, file]));
  if (
    !Array.isArray(value.candidateRecords) ||
    !Array.isArray(value.dynamicSlots) ||
    !Array.isArray(value.constructedRecords) ||
    !Array.isArray(value.diagnosticRecords)
  )
    throw new Error("selected style scan records are missing");
  for (const record of value.candidateRecords)
    exactKeys(record, ["file", "span", "source", "kind"]);
  for (const record of value.dynamicSlots) exactKeys(record, ["file", "span", "source"]);
  const candidateRecords = normalizeCandidateRecords(value.candidateRecords);
  if (value.dynamicSlots.length + value.constructedRecords.length > profile.limits.traceRecords)
    throw new Error("selected style scan joint trace count is invalid");
  const dynamicSlots = normalizeDynamicSlots(value.dynamicSlots);
  const constructedRecords = value.constructedRecords.map((record) => {
    exactKeys(record, SOURCE_SCAN_CONTRACT.constructedRecordFields);
    const file = filesByPath.get(record.file);
    if (file === undefined || !boundedSpan(record.span, file.bytes))
      throw new Error("selected style scan constructed span is invalid");
    return { file: record.file, span: [...record.span] };
  });
  for (const record of [...candidateRecords, ...dynamicSlots]) {
    const file = filesByPath.get(record.file);
    if (record.file === "<safelist>" && record.kind === "safelist") {
      if (!boundedSpan(record.span, 512)) throw new Error("selected safelist span is invalid");
    } else if (
      file === undefined ||
      record.kind === "safelist" ||
      !boundedSpan(record.span, file.bytes)
    )
      throw new Error("selected style scan source span is invalid");
    if (
      !record.source.isWellFormed() ||
      (record.kind !== undefined && Buffer.byteLength(record.source) > 16384) ||
      Buffer.byteLength(record.source) !== record.span[1] - record.span[0]
    )
      throw new Error("selected style scan source length differs from its span");
  }
  for (const records of [candidateRecords, dynamicSlots, constructedRecords]) {
    for (let index = 1; index < records.length; index += 1) {
      const previous = records[index - 1];
      const current = records[index];
      const order =
        Buffer.compare(Buffer.from(previous.file), Buffer.from(current.file)) ||
        previous.span[0] - current.span[0] ||
        previous.span[1] - current.span[1];
      if (order > 0) throw new Error("selected style scan records are not sorted");
    }
  }
  if (dynamicSlots.reduce((sum, slot) => sum + Buffer.byteLength(slot.source), 0) > 1048576)
    throw new Error("selected dynamic source exceeds its byte limit");
  const diagnosticRecords = normalizeSelectedDiagnostics(
    value.diagnosticRecords,
    filesByPath,
    rejectedByPath,
    normalizeDiagnosticRecords,
  );
  exactKeys(value.coverage, SOURCE_SCAN_CONTRACT.coverageFields);
  exactKeys(value.work, SOURCE_SCAN_CONTRACT.workFields);
  const sourceBytes = files.reduce((sum, file) => sum + file.bytes, 0);
  if (
    typeof value.coverage.complete !== "boolean" ||
    value.coverage.files !== files.length ||
    value.coverage.sourceBytes !== sourceBytes ||
    sourceBytes > profile.limits.sourceBytes ||
    value.candidates !== candidateRecords.length ||
    value.diagnostics !== diagnosticRecords.length ||
    !boundedCount(value.candidates, 16384) ||
    !boundedCount(value.diagnostics, 1024) ||
    !boundedCount(value.work.admissionAttempts, profile.limits.admissionAttempts) ||
    !boundedCount(value.work.admissionBytes, profile.limits.admissionBytes) ||
    !boundedCount(value.work.rejected, value.work.admissionAttempts) ||
    value.candidates + value.work.rejected > value.work.admissionAttempts
  )
    throw new Error("selected style scan accounting is invalid");
  const ordinaryRejections = normalizeOrdinaryRejections(value.work);
  if (
    !value.coverage.complete ||
    rejectedFiles.length > 0 ||
    diagnosticRecords.some((record) => record.impact !== "informational") ||
    value.work.admissionAttempts !== value.candidates + value.work.rejected
  )
    throw new Error("selected style scan is incomplete");
  return {
    format: value.format,
    version: value.version,
    contractRevision: value.contractRevision,
    contractDigest: value.contractDigest,
    selection: {
      ...selection,
      themeIdentity: { ...selection.themeIdentity },
      limits: { ...selection.limits },
    },
    implementationIdentity: value.implementationIdentity,
    inputIdentity: value.inputIdentity,
    dependencyIdentity: value.dependencyIdentity,
    coverage: { ...value.coverage },
    work: { ...value.work, ordinaryRejections },
    files,
    rejectedFiles,
    candidates: value.candidates,
    diagnostics: value.diagnostics,
    candidateRecords,
    dynamicSlots,
    constructedRecords,
    diagnosticRecords,
  };
}

function normalizeOrdinaryRejections(work) {
  if (
    !Array.isArray(work.ordinaryRejections) ||
    work.ordinaryRejections.length > SOURCE_SCAN_CONTRACT.ordinaryRejectionMaxCategories
  )
    throw new Error("selected ordinary rejection categories are invalid");
  let previous = "";
  let sum = 0;
  const rows = work.ordinaryRejections.map((row) => {
    exactKeys(row, SOURCE_SCAN_CONTRACT.ordinaryRejectionFields);
    if (
      typeof row.stage !== "string" ||
      typeof row.code !== "string" ||
      !Object.hasOwn(SOURCE_SCAN_CONTRACT.ordinaryRejectionCodes, row.stage) ||
      !SOURCE_SCAN_CONTRACT.ordinaryRejectionCodes[row.stage].includes(row.code) ||
      !boundedCount(row.count, work.admissionAttempts) ||
      row.count === 0 ||
      !boundedCount(row.overlongCount, row.count)
    )
      throw new Error("selected ordinary rejection row is invalid");
    const label = `${row.stage}\0${row.code}`;
    if (label <= previous)
      throw new Error("selected ordinary rejection categories are not unique and sorted");
    previous = label;
    sum += row.count;
    if (!boundedCount(sum, work.admissionAttempts))
      throw new Error("selected ordinary rejection total is invalid");
    return { stage: row.stage, code: row.code, count: row.count, overlongCount: row.overlongCount };
  });
  if (sum !== work.rejected)
    throw new Error("selected ordinary rejection total differs from rejected count");
  return rows;
}

export function assertUniqueJsonKeys(source) {
  const objects = [];
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === "{" || character === "[") {
      if (objects.length >= 128) throw new Error("selected JSON nesting exceeds its limit");
      objects.push(character === "{" ? new Set() : null);
    } else if (character === "}" || character === "]") objects.pop();
    else if (character === '"') {
      const start = index;
      for (index += 1; index < source.length; index += 1) {
        if (source[index] === "\\") index += 1;
        else if (source[index] === '"') break;
      }
      let next = index + 1;
      while (/\s/u.test(source[next] ?? "x")) next += 1;
      if (source[next] === ":") {
        const key = JSON.parse(source.slice(start, index + 1));
        const keys = objects.at(-1);
        if (keys === null || keys === undefined || keys.has(key))
          throw new Error("selected JSON has duplicate keys");
        keys.add(key);
      }
    }
  }
}

function normalizeSelectedDiagnostics(
  records,
  filesByPath,
  rejectedByPath,
  normalizeDiagnosticRecords,
) {
  return records.map((record) => {
    exactKeys(record, ["kind", "message", "impact"], ["file", "span"]);
    const messages = {
      "file-too-large": "source file exceeds its byte limit",
      "invalid-utf8": "source file is not valid UTF-8",
      "too-many-candidates": "source candidate count exceeds its limit",
      "token-too-long": "source candidate exceeds its byte limit",
      "incomplete-string": "source string is incomplete",
      "empty-glob": "source glob must not be empty",
      "invalid-root": "source scan root must be an existing file or directory",
      "scan-limit-exceeded": "source scan exceeds its resource limit",
    };
    if (!Object.hasOwn(messages, record.kind) || messages[record.kind] !== record.message)
      throw new Error("selected diagnostic code or message is invalid");
    const normalized = normalizeDiagnosticRecords([record])[0];
    if (!["informational", "incomplete"].includes(record.impact))
      throw new Error("selected diagnostic impact is invalid");
    const file = filesByPath.get(record.file);
    const rejected = rejectedByPath.get(record.file);
    if (
      record.file !== undefined &&
      file === undefined &&
      rejected === undefined &&
      record.file !== "<safelist>"
    )
      throw new Error("selected diagnostic file is unknown");
    if (
      rejected !== undefined &&
      (record.kind !== rejected.reason ||
        (rejected.reason === "file-too-large" &&
          rejected.readBytes === 0 &&
          record.span !== undefined))
    )
      throw new Error("selected diagnostic span or rejection kind is invalid");
    if (
      record.span !== undefined &&
      !boundedSpan(
        record.span,
        file?.bytes ?? rejected?.readBytes ?? (record.file === "<safelist>" ? 512 : 0),
      )
    )
      throw new Error("selected diagnostic span is invalid");
    if (record.impact === "informational" && record.kind !== "constructed-fragment")
      throw new Error("selected diagnostic impact is invalid");
    return { ...normalized, impact: record.impact };
  });
}
