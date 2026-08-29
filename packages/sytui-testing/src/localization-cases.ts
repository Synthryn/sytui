import {
  LOCALIZATION_LAYERS,
  type LocalizationCase,
  type LocalizationEvidence,
  type LocalizationEvidenceStatus,
  type LocalizationLayer,
  type LocalizationStage,
} from "./localization-types.ts";

export const FIELD_NAMES: Readonly<Record<LocalizationLayer, readonly string[]>> = Object.freeze({
  semantic: Object.freeze([
    "revision",
    "focusNode",
    "actionId",
    "selection",
    "errorCode",
    "cancellation",
    "generation",
    "portalOwner",
    "accessibleText",
    "closeReason",
  ]),
  "native-applied": Object.freeze([
    "viewportColumns",
    "viewportRows",
    "panelWidth",
    "panelHeight",
    "spanOwner",
    "clipRect",
    "styleId",
    "hitOwner",
    "cursorIntent",
    "unicodeWidth",
    "transactionId",
    "frameHash",
    "geometryHash",
    "outputBytes",
    "appliedRevision",
    "appliedGeneration",
    "rootEpoch",
    "nativeSpanCount",
    "nativeCellCount",
    "outputWitness",
  ]),
});

const FIELD_EVIDENCE_STATUS: Readonly<
  Record<LocalizationLayer, Readonly<Record<string, LocalizationEvidenceStatus>>>
> = Object.freeze({
  semantic: Object.freeze({
    revision: "observed",
    focusNode: "observed",
    actionId: "observed",
    selection: "observed",
    errorCode: "unavailable",
    cancellation: "unavailable",
    generation: "observed",
    portalOwner: "unavailable",
    accessibleText: "observed",
    closeReason: "unavailable",
  }),
  "native-applied": Object.freeze({
    viewportColumns: "observed",
    viewportRows: "observed",
    panelWidth: "observed",
    panelHeight: "observed",
    spanOwner: "observed",
    clipRect: "observed",
    styleId: "observed",
    hitOwner: "observed",
    cursorIntent: "observed",
    unicodeWidth: "observed",
    transactionId: "observed",
    frameHash: "observed",
    geometryHash: "observed",
    outputBytes: "observed",
    appliedRevision: "observed",
    appliedGeneration: "observed",
    rootEpoch: "observed",
    nativeSpanCount: "observed",
    nativeCellCount: "observed",
    outputWitness: "observed",
  }),
});

export function parseCases(
  input: unknown,
):
  | { readonly ok: true; readonly cases: readonly LocalizationCase[] }
  | { readonly ok: false; readonly errors: readonly string[] } {
  if (!Array.isArray(input)) return { ok: false, errors: ["fixture is not an array"] };
  const errors: string[] = [];
  const ids = new Set<string>();
  const cases: LocalizationCase[] = [];
  input.forEach((value, index) => {
    if (!isRecord(value)) {
      errors.push(`case ${index} is not an object`);
      return;
    }
    const id = readString(value.id);
    const layer = readLayer(value.layer);
    const field = readString(value.field);
    const defect = readString(value.defect);
    const claim = readString(value.claim);
    const declaredStatus = readEvidenceStatus(value.evidenceStatus);
    if (id === null || layer === null || field === null || defect === null || claim === null) {
      errors.push(`case ${index} has an invalid field`);
      return;
    }
    if (value.evidenceStatus !== undefined && declaredStatus === null) {
      errors.push(`case ${index} has an invalid evidenceStatus`);
      return;
    }
    if (ids.has(id)) errors.push(`duplicate case id ${id}`);
    ids.add(id);
    if (!FIELD_NAMES[layer].includes(field)) {
      errors.push(`case ${index} targets unavailable ${layer} field ${field}`);
    }
    const inferredStatus = evidenceStatusFor(layer, field);
    if (declaredStatus !== null && declaredStatus !== inferredStatus) {
      errors.push(`case ${index} evidenceStatus does not match ${layer}.${field}`);
      return;
    }
    const evidenceStatus = declaredStatus ?? inferredStatus;
    cases.push(Object.freeze({ id, layer, field, defect, claim, evidenceStatus }));
  });
  if (cases.length !== 30) errors.push(`expected 30 cases, received ${cases.length}`);
  for (const layer of LOCALIZATION_LAYERS) {
    const expected = layer === "semantic" ? 10 : 20;
    if (countLayer(cases, layer) !== expected) {
      errors.push(`expected ${expected} ${layer} cases`);
    }
  }
  return errors.length === 0
    ? { ok: true, cases: Object.freeze(cases) }
    : { ok: false, errors: Object.freeze(errors) };
}

export function countLayer(cases: readonly LocalizationCase[], layer: LocalizationLayer): number {
  return cases.filter((candidate) => candidate.layer === layer).length;
}

export function evidenceStatusFor(
  layer: LocalizationLayer,
  field: string,
): LocalizationEvidenceStatus {
  return FIELD_EVIDENCE_STATUS[layer][field] ?? "unavailable";
}

/** Change one evidence field without constructing a fabricated native artifact. */
export function mutateEvidence(
  baseline: LocalizationEvidence,
  candidate: LocalizationCase,
): LocalizationEvidence {
  const sentinel = `defect:${candidate.id}`;
  return Object.freeze({
    semantic:
      candidate.layer === "semantic"
        ? Object.freeze({ ...baseline.semantic, [candidate.field]: sentinel })
        : baseline.semantic,
    "native-applied":
      candidate.layer === "native-applied"
        ? Object.freeze({ ...baseline["native-applied"], [candidate.field]: sentinel })
        : baseline["native-applied"],
  });
}

export function stageForCase(candidate: LocalizationCase): LocalizationStage {
  return candidate.layer;
}

export function layerForStage(stage: LocalizationStage): LocalizationLayer {
  return stage;
}

export function stageOrder(stage: LocalizationStage): number {
  return stage === "semantic" ? 0 : 1;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readLayer(value: unknown): LocalizationLayer | null {
  if (value === "semantic" || value === "native-applied") return value;
  return null;
}

function readEvidenceStatus(value: unknown): LocalizationEvidenceStatus | null {
  if (value === "observed" || value === "unavailable") return value;
  if (value === undefined) return null;
  return null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
