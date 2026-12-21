import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { canonicalizeContractValue } from "../../src/spec/canonical.ts";
import {
  normalizeJsonValue,
  parseJsonStrict,
  serializeCanonicalJson,
} from "../../src/spec/json.ts";
import { SCHEMA_DOCUMENTS, SCHEMA_ENTRYPOINTS } from "../../src/spec/schema-documents.ts";
import {
  accessibilityExtendedStateSnapshot,
  accessibilitySnapshot,
  benchmarkEnvironment,
  benchmarkResult,
  capabilitySnapshot,
  cellFrame,
  extensionManifest,
  failureRecord,
  resourceProfile,
  routeEvidence,
  sceneSnapshot,
  scenario,
  semanticSnapshot,
  terminalTransaction,
  traceRecord,
} from "./contract-sample-documents.mjs";
import { compareUtf16 } from "../../../../scripts/lib/canonical-json.mjs";
const repositoryRoot = resolve(import.meta.dirname, "../../../..");
const checkedOutputRoot = resolve(repositoryRoot, "spec/sytui");
const mode = process.argv[2] ?? "--write";
if (mode !== "--write" && mode !== "--check") {
  throw new Error("use --write to regenerate artifacts or --check to verify them");
}
const temporaryOutputRoot =
  mode === "--check" ? mkdtempSync(resolve(tmpdir(), "sytui-contract-artifacts-")) : null;
const outputRoot = temporaryOutputRoot ?? checkedOutputRoot;
const schemaRoot = resolve(outputRoot, "schemas");
function contractManifest() {
  const parsed = parseJsonStrict(readFileSync(resolve(checkedOutputRoot, "manifest.json"), "utf8"));
  if (!parsed.ok) throw new Error(`contract manifest parse failed: ${parsed.error.code}`);
  if (parsed.value === null || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
    throw new Error("contract manifest root must be an object");
  }
  return parsed.value;
}

const validInputs = [
  ["scene", "SceneSnapshot", sceneSnapshot()],
  [
    "scene-pointer-only",
    "SceneSnapshot",
    (() => {
      const input = sceneSnapshot();
      input.nodes[1].bindings[0].keyboardRoutes = [];
      return input;
    })(),
  ],
  [
    "scene-keyboard-only",
    "SceneSnapshot",
    (() => {
      const input = sceneSnapshot();
      input.nodes[1].bindings[0].pointerRoutes = [];
      return input;
    })(),
  ],
  ["semantic", "SemanticSnapshot", semanticSnapshot()],
  ["cell-frame", "CellFrame", cellFrame()],
  ["terminal-transaction", "TerminalTransaction", terminalTransaction()],
  ["capabilities", "CapabilitySnapshot", capabilitySnapshot()],
  ["resource-profile", "ResourceProfile", resourceProfile()],
  ["route-evidence", "RouteEvidence", routeEvidence()],
  [
    "mode-lease",
    "ModeLease",
    { mode: "raw", count: 1, priorState: "disabled", targetState: "enabled", state: "acquired" },
  ],
  ["accessibility", "AccessibilitySnapshot", accessibilitySnapshot()],
  ["accessibility-extended-state", "AccessibilitySnapshot", accessibilityExtendedStateSnapshot()],
  [
    "bridge-action",
    "BridgeAction",
    {
      spec: { contractId: "accessibility", revision: "0.8" },
      sessionGeneration: "1",
      revision: "1",
      nodeId: "1",
      action: "activate",
      value: null,
    },
  ],
  ["extension-manifest", "ExtensionManifest", extensionManifest()],
  [
    "capability-request",
    "CapabilityRequest",
    { capability: "task.timer", required: false, scope: "instance" },
  ],
  ["contract-manifest", "ContractManifest", contractManifest()],
  ["contract-revision", "ContractRevisionRecord", contractManifest().revisions[0]],
  ["feature-revision", "FeatureRevision", contractManifest().requiredFeatures[0]],
  ["compatibility-axes", "CompatibilityAxes", contractManifest().compatibilityAxes],
  ["failure-record", "FailureRecord", failureRecord()],
  ["task-outcome", "TaskOutcome", { kind: "failed", taskId: "1", failure: failureRecord() }],
  ["scenario", "Scenario", scenario()],
  ["trace-record", "TraceRecord", traceRecord()],
  [
    "trace-gap",
    "TraceGap",
    {
      spec: { contractId: "traces", revision: "0.6" },
      traceSchema: "0.1",
      sessionId: "1",
      runId: "1",
      fromSequence: "2",
      toSequence: "4",
      droppedRecords: 3,
      reason: "buffer-overflow",
    },
  ],
  ["benchmark-environment", "BenchmarkEnvironment", benchmarkEnvironment()],
  ["benchmark-result", "BenchmarkResult", benchmarkResult()],
];

const invalidInputs = [
  {
    id: "duplicate-json-key",
    schemaId: "ResourceProfile",
    kind: "json-text",
    jsonText: '{"profileId":"default","profileId":"shadow"}',
    expectedCode: "SYTUI_BOUNDARY_DUPLICATE_KEY",
  },
  {
    id: "invalid-unicode",
    schemaId: "ResourceProfile",
    kind: "json-text",
    jsonText: '{"profileId":"\\uD800"}',
    expectedCode: "SYTUI_BOUNDARY_INVALID_UNICODE",
  },
  {
    id: "unsafe-numeric-projection",
    schemaId: "ResourceProfile",
    kind: "json-text",
    jsonText: '{"memoryBytes":9007199254740992}',
    expectedCode: "SYTUI_BOUNDARY_UNSAFE_NUMBER",
  },
  {
    id: "unknown-scene-field",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: { ...sceneSnapshot(), future: true },
    expectedCode: "SYTUI_SCHEMA_VALIDATION_FAILED",
  },
  {
    id: "missing-required-scene-field",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: (() => {
      const input = sceneSnapshot();
      delete input.revision;
      return input;
    })(),
    expectedCode: "SYTUI_SCHEMA_VALIDATION_FAILED",
  },
  {
    id: "uint64-out-of-range",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: { ...sceneSnapshot(), sessionGeneration: "18446744073709551616" },
    expectedCode: "SYTUI_ID_OUT_OF_RANGE",
  },
  {
    id: "pointer-routes-omitted",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: (() => {
      const input = sceneSnapshot();
      delete input.nodes[1].bindings[0].pointerRoutes;
      return input;
    })(),
    expectedCode: "SYTUI_SCHEMA_VALIDATION_FAILED",
  },
  {
    id: "keyboard-routes-omitted",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: (() => {
      const input = sceneSnapshot();
      delete input.nodes[1].bindings[0].keyboardRoutes;
      return input;
    })(),
    expectedCode: "SYTUI_SCHEMA_VALIDATION_FAILED",
  },
  {
    id: "dangling-scene-child",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: (() => {
      const input = sceneSnapshot();
      input.nodes[0].children[0] = "99";
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "scene-ownership-cycle",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: (() => {
      const input = sceneSnapshot();
      input.roots[0].nodeId = "2";
      input.nodes[0].children = [];
      input.nodes[1].children = ["1"];
      input.nodes[0].children = ["2", "3"];
      return input;
    })(),
    expectedCode: "SYTUI_GRAPH_CYCLE",
  },
  {
    id: "orphan-cell-continuation",
    schemaId: "CellFrame",
    kind: "value",
    value: (() => {
      const input = cellFrame();
      input.cells[1].headOffset = 2;
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "cell-head-at-wrong-position",
    schemaId: "CellFrame",
    kind: "value",
    value: (() => {
      const input = cellFrame();
      input.cells[2] = { kind: "head", spanId: "1" };
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "continuation-outside-owner-width",
    schemaId: "CellFrame",
    kind: "value",
    value: (() => {
      const input = cellFrame();
      input.spans[0].width = 1;
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "duplicate-cell-span-ownership",
    schemaId: "CellFrame",
    kind: "value",
    value: (() => {
      const input = cellFrame();
      input.spans.push({ ...input.spans[0], id: "3" });
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "span-exceeds-frame-row",
    schemaId: "CellFrame",
    kind: "value",
    value: (() => {
      const input = cellFrame();
      input.spans[1].width = 2;
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "writer-offset-out-of-range",
    schemaId: "TerminalTransaction",
    kind: "value",
    value: { ...terminalTransaction(), acceptedByteOffset: 3 },
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "transaction-output-budget-exceeded",
    schemaId: "TerminalTransaction",
    kind: "value",
    value: (() => {
      const input = terminalTransaction();
      input.resourceProfile.outputBytes = 1;
      return input;
    })(),
    expectedCode: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
  },
  {
    id: "transaction-operation-budget-exceeded",
    schemaId: "TerminalTransaction",
    kind: "value",
    value: (() => {
      const input = terminalTransaction();
      input.resourceProfile.terminalOperations = 1;
      return input;
    })(),
    expectedCode: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
  },
  {
    id: "transaction-boundary-budget-exceeded",
    schemaId: "TerminalTransaction",
    kind: "value",
    value: (() => {
      const input = terminalTransaction();
      input.resourceProfile.writeBoundaries = 1;
      return input;
    })(),
    expectedCode: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
  },
  {
    id: "transaction-message-budget-exceeded",
    schemaId: "TerminalTransaction",
    kind: "value",
    value: (() => {
      const input = terminalTransaction();
      input.resourceProfile.messageBytes = 1;
      return input;
    })(),
    expectedCode: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
  },
  {
    id: "unordered-semantic-trace",
    schemaId: "SemanticSnapshot",
    kind: "value",
    value: (() => {
      const input = semanticSnapshot();
      input.trace[1].sequence = "1";
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "unknown-accessibility-checked-state",
    schemaId: "AccessibilitySnapshot",
    kind: "value",
    value: (() => {
      const input = accessibilitySnapshot();
      input.nodes[0].state.checked = "indeterminate";
      return input;
    })(),
    expectedCode: "SYTUI_SCHEMA_VALIDATION_FAILED",
  },
  {
    id: "dangling-accessibility-focus",
    schemaId: "AccessibilitySnapshot",
    kind: "value",
    value: { ...accessibilitySnapshot(), focusedNodeId: "99" },
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "stale-scenario-capabilities",
    schemaId: "Scenario",
    kind: "value",
    value: (() => {
      const input = scenario();
      input.capabilitySnapshot.routeGeneration = "2";
      input.capabilitySnapshot.evidence[0].routeGeneration = "2";
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "invalid-benchmark-percentiles",
    schemaId: "BenchmarkResult",
    kind: "value",
    value: { ...benchmarkResult(), p95Micros: 5000 },
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "duplicate-capability-request",
    schemaId: "ExtensionManifest",
    kind: "value",
    value: (() => {
      const input = extensionManifest();
      input.capabilityRequests.push({ ...input.capabilityRequests[0] });
      return input;
    })(),
    expectedCode: "SYTUI_CROSS_REFERENCE_INVALID",
  },
  {
    id: "untrusted-critical-manifest-feature",
    schemaId: "ContractManifest",
    kind: "value",
    value: Object.assign({}, contractManifest(), {
      requiredFeatures: [
        ...contractManifest().requiredFeatures,
        { featureId: "future-critical", revision: "0.1" },
      ],
    }),
    expectedCode: "SYTUI_HASH_MISMATCH",
  },
  {
    id: "terminal-control-in-unknown-field",
    schemaId: "SceneSnapshot",
    kind: "value",
    value: { ...sceneSnapshot(), ["future\u001b[31m\u009b"]: true },
    expectedCode: "SYTUI_SCHEMA_VALIDATION_FAILED",
  },
  {
    id: "direct-object-cycle",
    schemaId: "SceneSnapshot",
    kind: "runtime-cycle",
    expectedCode: "SYTUI_BOUNDARY_CYCLE",
  },
];

function normalized(value) {
  const result = normalizeJsonValue(value);
  if (!result.ok) throw new Error(`artifact value normalization failed: ${result.error.code}`);
  return result.value;
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

const DIGEST_PLACEHOLDER = "0".repeat(64);

function canonicalValuesDigest(value) {
  const masked = JSON.parse(JSON.stringify(value));
  const manifestCases = [...masked.cases, ...masked.invalidCases].filter(
    (candidate) =>
      typeof candidate.value === "object" &&
      candidate.value !== null &&
      candidate.value.manifestDigest !== undefined,
  );
  if (manifestCases.length === 0) {
    throw new Error("canonical values are missing the ContractManifest fixture");
  }
  for (const manifestCase of manifestCases) {
    manifestCase.value.manifestDigest = DIGEST_PLACEHOLDER;
    manifestCase.value.artifactDigests = {
      canonicalValues: DIGEST_PLACEHOLDER,
      compatibilityMatrix: DIGEST_PLACEHOLDER,
      invalidFixtures: DIGEST_PLACEHOLDER,
    };
    if (typeof manifestCase.canonicalJson === "string") {
      manifestCase.canonicalJson = serializeCanonicalJson(normalized(manifestCase.value));
      manifestCase.sha256 = sha256(manifestCase.canonicalJson);
    }
  }
  const canonical = serializeCanonicalJson(normalized(masked));
  return sha256(canonical);
}

function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function countClosedObjects(value) {
  if (value === null || typeof value !== "object") return 0;
  if (Array.isArray(value))
    return value.reduce((total, item) => total + countClosedObjects(item), 0);
  let count = 0;
  if (value.type === "object") {
    if (value.additionalProperties !== false) throw new Error("open object schema detected");
    count += 1;
  }
  for (const child of Object.values(value)) count += countClosedObjects(child);
  return count;
}

mkdirSync(schemaRoot, { recursive: true });

const fileNames = {
  "sytui.core": "sytui.core.schema.json",
  events: "events.schema.json",
  CellFrame: "cell-frame.schema.json",
  TerminalTransaction: "terminal-transaction.schema.json",
  accessibility: "accessibility.schema.json",
  scenarios: "scenarios.schema.json",
  traces: "traces.schema.json",
};

const documentReports = [];
for (const [contractId, schemaDocument] of Object.entries(SCHEMA_DOCUMENTS)) {
  const fileName = fileNames[contractId];
  if (fileName === undefined) throw new Error(`missing schema filename for ${contractId}`);
  const normalizedDocument = normalized(schemaDocument);
  const canonical = serializeCanonicalJson(normalizedDocument);
  writeFileSync(resolve(schemaRoot, fileName), json(normalizedDocument), "utf8");
  documentReports.push({
    contractId,
    revision:
      contractId === "sytui.core"
        ? "0.15"
        : contractId === "events"
          ? "0.9"
          : contractId === "accessibility"
            ? "0.8"
            : "0.6",
    path: `schemas/${fileName}`,
    canonicalSha256: sha256(canonical),
    closedObjectSchemas: countClosedObjects(normalizedDocument),
    entrypoints: Object.entries(SCHEMA_ENTRYPOINTS)
      .filter(([, entrypoint]) => entrypoint.document === contractId)
      .map(([schemaId]) => schemaId)
      .toSorted(),
  });
}

const sortedDocumentReports = documentReports.toSorted((left, right) =>
  compareUtf16(left.contractId, right.contractId),
);
const manifest = contractManifest();
for (const documentReport of sortedDocumentReports) {
  if (manifest.schemaHashes?.[documentReport.contractId] !== documentReport.canonicalSha256) {
    throw new Error(`manifest schema hash is stale for ${documentReport.contractId}`);
  }
}
const reportPayload = {
  reportRevision: "0.15",
  contractRevision: "sytui.core:0.15",
  schemaDialect: "https://json-schema.org/draft/2020-12/schema",
  canonicalization: "RFC8785",
  closure: "additionalProperties-false-on-every-object-schema",
  manifestDigest: manifest.manifestDigest,
  identityDecision: {
    kind: "new-minor-revision",
    from: "sytui.core:0.14",
    to: "sytui.core:0.15",
    previousManifestDigest: "ea1e5ab57f8975df964879b618f534257b4e7fd491d97bcf600a1f8bbb071cff",
    reason:
      "Extend the closed semantic vocabulary with the menuitemcheckbox, menuitemradio, alertdialog, and navigation roles and the optional activeDescendant, current, level, modal, multiselectable, orientation, posInSet, setSize, and sort state fields",
  },
  documents: sortedDocumentReports,
};
const catalogCanonical = serializeCanonicalJson(
  normalized({
    contractRevision: reportPayload.contractRevision,
    schemaDialect: reportPayload.schemaDialect,
    canonicalization: reportPayload.canonicalization,
    closure: reportPayload.closure,
    documents: reportPayload.documents,
  }),
);
const report = { ...reportPayload, catalogDigest: sha256(catalogCanonical) };
writeFileSync(resolve(outputRoot, "closed-schema-report.json"), json(report), "utf8");

const cases = validInputs.map(([id, schemaId, value]) => {
  if (typeof id !== "string" || typeof schemaId !== "string") {
    throw new Error("valid vector identity is malformed");
  }
  const result = canonicalizeContractValue(schemaId, value);
  if (!result.ok) throw new Error(`valid vector ${id} failed: ${result.error.code}`);
  return {
    id,
    schemaId,
    value: normalized(value),
    canonicalJson: result.value.canonicalJson,
    sha256: result.value.sha256,
  };
});
const canonicalValuesArtifact = {
  fixtureRevision: "0.15",
  contractRevision: "sytui.core:0.15",
  canonicalization: "RFC8785-after-closed-schema-validation",
  schemaCatalogDigest: report.catalogDigest,
  cases,
  invalidCases: invalidInputs,
};
writeFileSync(resolve(outputRoot, "canonical-values.json"), json(canonicalValuesArtifact), "utf8");

const invalidLines = invalidInputs.map(
  (fixture) =>
    `| \`${fixture.id}\` | \`${fixture.schemaId}\` | \`${fixture.expectedCode}\` | ${fixture.kind} |`,
);
const invalidReport = `# SyTUI malformed boundary fixtures

Contract: \`sytui.core:0.15\`

These vectors are rejected before canonical hashing. Diagnostics contain only
stable codes, bounded structural paths, and actionable remedies; fixture
payloads are not copied into errors. Direct runtime-only cases are constructed
by the package test and do not have a JSON representation.

| Fixture | Schema | Expected code | Input form |
| ------- | ------ | ------------- | ---------- |
${invalidLines.join("\n")}

The rejection tests preserve the prior accepted canonical value and hash. The
scene fixtures also prove unique ownership, cycle/reference rejection, and
explicit keyboard or pointer-only routing for every declared action binding.
`;
writeFileSync(resolve(outputRoot, "invalid-fixtures.md"), invalidReport, "utf8");

const expectedArtifactDigests = {
  canonicalValues: canonicalValuesDigest(canonicalValuesArtifact),
  compatibilityMatrix: sha256(
    readFileSync(resolve(checkedOutputRoot, "compatibility-matrix.json"), "utf8"),
  ),
  invalidFixtures: "",
};

const formatterPackage = JSON.parse(
  readFileSync(resolve(repositoryRoot, "node_modules/oxfmt/package.json"), "utf8"),
);
const formatterBin =
  typeof formatterPackage.bin === "string" ? formatterPackage.bin : formatterPackage.bin?.oxfmt;
if (typeof formatterBin !== "string") throw new Error("oxfmt package does not declare its CLI");
const formatterCli = resolve(
  dirname(resolve(repositoryRoot, "node_modules/oxfmt/package.json")),
  formatterBin,
);
execFileSync(
  process.execPath,
  [
    formatterCli,
    "--config",
    resolve(repositoryRoot, ".oxfmtrc.json"),
    "--write",
    resolve(outputRoot, "canonical-values.json"),
    resolve(outputRoot, "closed-schema-report.json"),
    resolve(outputRoot, "invalid-fixtures.md"),
    schemaRoot,
  ],
  { cwd: repositoryRoot, stdio: "inherit" },
);

expectedArtifactDigests.invalidFixtures = sha256(
  readFileSync(resolve(outputRoot, "invalid-fixtures.md"), "utf8"),
);
const artifactDigestsArePlaceholders = Object.values(manifest.artifactDigests).every(
  (digest) => digest === DIGEST_PLACEHOLDER,
);
if (
  !artifactDigestsArePlaceholders &&
  JSON.stringify(manifest.artifactDigests) !== JSON.stringify(expectedArtifactDigests)
) {
  throw new Error(
    `manifest artifact digests are stale; expected ${JSON.stringify(expectedArtifactDigests)}`,
  );
}

const generatedFiles = [
  "canonical-values.json",
  "closed-schema-report.json",
  "invalid-fixtures.md",
  ...Object.values(fileNames).map((fileName) => `schemas/${fileName}`),
];
if (mode === "--check") {
  try {
    for (const relativePath of generatedFiles) {
      const generated = readFileSync(resolve(outputRoot, relativePath), "utf8");
      const checked = readFileSync(resolve(checkedOutputRoot, relativePath), "utf8");
      if (generated !== checked) {
        throw new Error(
          `contract artifact ${relativePath} is stale; run pnpm --filter=@synthryn/sytui run artifacts:update`,
        );
      }
    }
  } finally {
    if (temporaryOutputRoot !== null) rmSync(temporaryOutputRoot, { force: true, recursive: true });
  }
}

process.stdout.write(
  `generated ${sortedDocumentReports.length} closed schemas, ${cases.length} canonical vectors, and ${invalidInputs.length} invalid vectors\n`,
);
