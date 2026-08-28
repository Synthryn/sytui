import type { NativeCustomSurfaceRenderRequest } from "./native-custom-surface-private.ts";
import {
  MAX_CUSTOM_SURFACE_METADATA_BYTES,
  nativeArray,
  nativeDataAlias,
  nativeDataProperty,
  nativeRecord,
  requiredCoordinate,
  requiredNonEmptyString,
  requiredWidth,
  validateNativeMetadata,
} from "./native-custom-surface-validation.ts";

const MAX_CUSTOM_SURFACE_DIMENSION = 32_768;
const TEXT_ENCODER = new TextEncoder();

interface TextBudget {
  metadataBytes: number;
  textBytes: number;
  textUnits: number;
}

interface NativeCustomSurfaceRecord {
  readonly [key: string]: unknown;
}

interface NativeVisualSpan {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly width: number;
}

interface ValidatedNativeOutput {
  readonly budget: TextBudget;
  readonly visual: readonly NativeVisualSpan[];
}

export function validateNativeCustomSurfaceOutput(
  value: Readonly<Record<string, unknown>>,
  request: NativeCustomSurfaceRenderRequest,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  const source = nativeRecord(value, "native custom surface output", artifactPath, invalidArtifact);
  const limits = request.limits;
  const cells = nativeArray(
    nativeDataProperty(source, "cells", artifactPath, invalidArtifact),
    "native custom surface cells",
    limits.maxOutputSpans,
    artifactPath,
    invalidArtifact,
  );
  const runs = nativeArray(
    nativeDataProperty(source, "runs", artifactPath, invalidArtifact),
    "native custom surface runs",
    limits.maxOutputSpans,
    artifactPath,
    invalidArtifact,
  );
  if (cells.length + runs.length > limits.maxOutputSpans) {
    throw invalidArtifact(
      "native custom surface output spans exceed the resource limit",
      artifactPath,
    );
  }
  const validatedOutput = validateNativeOutputEntries(
    cells,
    runs,
    request,
    artifactPath,
    invalidArtifact,
  );
  const metadata = validateNativeOutputMetadata(
    source,
    request,
    limits.maxTextUnits,
    validatedOutput.budget,
    artifactPath,
    invalidArtifact,
  );
  validateNativeOutputEvidence(
    source,
    request,
    validatedOutput,
    metadata,
    artifactPath,
    invalidArtifact,
  );
}

interface NativeOutputMetadata {
  readonly frameHash: string;
  readonly profile: string;
}

function validateNativeOutputMetadata(
  source: NativeCustomSurfaceRecord,
  request: NativeCustomSurfaceRenderRequest,
  maximumTextUnits: number,
  budget: TextBudget,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): NativeOutputMetadata {
  const clipped = nativeDataProperty(source, "clipped", artifactPath, invalidArtifact);
  if (typeof clipped !== "boolean")
    throw invalidArtifact("native custom surface clipped must be boolean", artifactPath);
  const malformed = nativeDataAlias(
    source,
    "malformedTextClusters",
    "malformed_text_clusters",
    artifactPath,
    invalidArtifact,
  );
  if (
    typeof malformed !== "number" ||
    !Number.isSafeInteger(malformed) ||
    malformed < 0 ||
    malformed > maximumTextUnits
  ) {
    throw invalidArtifact(
      "native custom surface malformed text count is out of range",
      artifactPath,
    );
  }
  const profile = nativeDataProperty(source, "profile", artifactPath, invalidArtifact);
  const columns = nativeDataProperty(source, "columns", artifactPath, invalidArtifact);
  const rows = nativeDataProperty(source, "rows", artifactPath, invalidArtifact);
  if (profile !== request.profile || columns !== request.columns || rows !== request.rows) {
    throw invalidArtifact("native custom surface output does not match its request", artifactPath);
  }
  const frameHash = nativeDataAlias(
    source,
    "frameHash",
    "frame_hash",
    artifactPath,
    invalidArtifact,
  );
  if (typeof frameHash !== "string" || !/^(0|[1-9][0-9]*)$/u.test(frameHash)) {
    throw invalidArtifact("native custom surface frame hash is not canonical", artifactPath);
  }
  try {
    if (BigInt(frameHash) > (1n << 64n) - 1n)
      throw invalidArtifact("native custom surface frame hash is out of range", artifactPath);
  } catch (cause: unknown) {
    if (cause instanceof Error && cause.message.includes("SYTUI_NATIVE_ARTIFACT_INVALID"))
      throw cause;
    throw invalidArtifact("native custom surface frame hash is not canonical", artifactPath);
  }
  if (typeof profile !== "string")
    throw invalidArtifact("native custom surface profile is not a string", artifactPath);
  addMetadataBudget(budget, profile);
  addMetadataBudget(budget, frameHash);
  return { frameHash, profile };
}

function validateNativeOutputEvidence(
  source: NativeCustomSurfaceRecord,
  request: NativeCustomSurfaceRenderRequest,
  validatedOutput: ValidatedNativeOutput,
  metadata: NativeOutputMetadata,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  const spans = nativeArray(
    nativeDataProperty(source, "spans", artifactPath, invalidArtifact),
    "native custom surface spans",
    request.limits.maxOutputSpans,
    artifactPath,
    invalidArtifact,
  );
  if (spans.length !== validatedOutput.visual.length)
    throw invalidArtifact(
      "native custom surface evidence must contain one span per visual output",
      artifactPath,
    );
  const evidence: NativeVisualSpan[] = [];
  for (const [index, spanValue] of spans.entries()) {
    const span = nativeRecord(
      spanValue,
      "native custom surface span " + index,
      artifactPath,
      invalidArtifact,
    );
    const text = requiredNonEmptyString(
      nativeDataProperty(span, "text", artifactPath, invalidArtifact),
      "native custom surface span " + index + " text",
      artifactPath,
      invalidArtifact,
    );
    const column = requiredCoordinate(
      nativeDataProperty(span, "column", artifactPath, invalidArtifact),
      "native custom surface span " + index + " column",
      artifactPath,
      invalidArtifact,
    );
    const row = requiredCoordinate(
      nativeDataProperty(span, "row", artifactPath, invalidArtifact),
      "native custom surface span " + index + " row",
      artifactPath,
      invalidArtifact,
    );
    const width = requiredWidth(
      nativeDataProperty(span, "width", artifactPath, invalidArtifact),
      "native custom surface span " + index + " width",
      MAX_CUSTOM_SURFACE_DIMENSION,
      artifactPath,
      invalidArtifact,
    );
    validateWellFormedText(
      text,
      "native custom surface span " + index + " text",
      artifactPath,
      invalidArtifact,
    );
    validateVisible(
      { column, row, text, width },
      request,
      "native custom surface span " + index,
      artifactPath,
      invalidArtifact,
    );
    evidence.push({ column, row, text, width });
  }
  for (const [index, expected] of validatedOutput.visual.entries()) {
    const actual = evidence[index];
    if (
      actual === undefined ||
      actual.column !== expected.column ||
      actual.row !== expected.row ||
      actual.width !== expected.width ||
      actual.text !== expected.text
    ) {
      throw invalidArtifact(
        "native custom surface evidence span " + index + " does not match visual output",
        artifactPath,
      );
    }
  }
  addTextBudget(
    validatedOutput.budget,
    metadata.profile,
    TEXT_ENCODER.encode(metadata.profile).byteLength,
  );
  addTextBudget(
    validatedOutput.budget,
    metadata.frameHash,
    TEXT_ENCODER.encode(metadata.frameHash).byteLength,
  );
  for (const span of evidence)
    addTextBudget(validatedOutput.budget, span.text, TEXT_ENCODER.encode(span.text).byteLength);
  if (
    validatedOutput.budget.textUnits > request.limits.maxTextUnits ||
    validatedOutput.budget.textBytes > request.limits.maxTextBytes
  ) {
    throw invalidArtifact(
      "native custom surface evidence text exceeds the resource limit",
      artifactPath,
    );
  }
  if (validatedOutput.budget.metadataBytes > MAX_CUSTOM_SURFACE_METADATA_BYTES) {
    throw invalidArtifact(
      "native custom surface retained metadata exceeds its resource limit",
      artifactPath,
    );
  }
}

function validateNativeOutputEntries(
  cells: readonly unknown[],
  runs: readonly unknown[],
  request: NativeCustomSurfaceRenderRequest,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): ValidatedNativeOutput {
  const budget: TextBudget = { metadataBytes: 0, textBytes: 0, textUnits: 0 };
  addRequestTextBudget(request, budget);
  addRequestMetadataBudget(request, budget, artifactPath, invalidArtifact);
  const visual: NativeVisualSpan[] = [];
  validateNativeOutputEntryList(
    cells,
    false,
    request,
    budget,
    visual,
    artifactPath,
    invalidArtifact,
  );
  validateNativeOutputEntryList(runs, true, request, budget, visual, artifactPath, invalidArtifact);
  validateVisualSpans(visual, request, artifactPath, invalidArtifact);
  if (
    budget.textUnits > request.limits.maxTextUnits ||
    budget.textBytes > request.limits.maxTextBytes
  ) {
    throw invalidArtifact(
      "native custom surface output text exceeds the resource limit",
      artifactPath,
    );
  }
  return { budget, visual };
}

function validateNativeOutputEntryList(
  values: readonly unknown[],
  isRun: boolean,
  request: NativeCustomSurfaceRenderRequest,
  budget: TextBudget,
  output: NativeVisualSpan[],
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  for (const entryValue of values) {
    const entry = nativeRecord(
      entryValue,
      isRun ? "native custom surface run" : "native custom surface cell",
      artifactPath,
      invalidArtifact,
    );
    const visual = validateNativeOutputEntry(
      entry,
      isRun,
      request,
      artifactPath,
      invalidArtifact,
      (units, bytes) => {
        addTextBudgetValues(budget, units, bytes);
      },
      (value) => addMetadataBudget(budget, value),
    );
    output.push(visual);
  }
}

function validateNativeOutputEntry(
  entry: NativeCustomSurfaceRecord,
  isRun: boolean,
  request: NativeCustomSurfaceRenderRequest,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
  addText: (units: number, bytes: number) => void,
  addMetadata: (value: string) => void,
): NativeVisualSpan {
  const text = requiredNonEmptyString(
    nativeDataProperty(entry, "text", artifactPath, invalidArtifact),
    "native custom surface output text",
    artifactPath,
    invalidArtifact,
  );
  const width = requiredWidth(
    nativeDataProperty(entry, "width", artifactPath, invalidArtifact),
    "native custom surface output width",
    isRun ? MAX_CUSTOM_SURFACE_DIMENSION : 2,
    artifactPath,
    invalidArtifact,
  );
  const column = requiredCoordinate(
    nativeDataProperty(entry, "column", artifactPath, invalidArtifact),
    "native custom surface output column",
    artifactPath,
    invalidArtifact,
  );
  const row = requiredCoordinate(
    nativeDataProperty(entry, "row", artifactPath, invalidArtifact),
    "native custom surface output row",
    artifactPath,
    invalidArtifact,
  );
  validateWellFormedText(text, "native custom surface output text", artifactPath, invalidArtifact);
  validateVisible(
    { column, row, text, width },
    request,
    "native custom surface output",
    artifactPath,
    invalidArtifact,
  );
  addText(text.length, TEXT_ENCODER.encode(text).byteLength);
  validateNativeMetadata(entry, artifactPath, invalidArtifact, addMetadata);
  return { column, row, text, width };
}

function addRequestTextBudget(request: NativeCustomSurfaceRenderRequest, budget: TextBudget): void {
  for (const cell of request.cells) {
    addTextBudget(budget, cell.text, TEXT_ENCODER.encode(cell.text).byteLength);
  }
  for (const run of request.runs) {
    addTextBudget(budget, run.text, TEXT_ENCODER.encode(run.text).byteLength);
  }
}

function addRequestMetadataBudget(
  request: NativeCustomSurfaceRenderRequest,
  budget: TextBudget,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  for (const value of [request.alt, request.protocol, request.profile]) {
    addMetadataBudget(budget, value);
  }
  for (const entry of [...request.cells, ...request.runs]) {
    validateNativeMetadata(
      nativeRecord(entry, "native custom surface request metadata", artifactPath, invalidArtifact),
      artifactPath,
      invalidArtifact,
      (value) => addMetadataBudget(budget, value),
    );
  }
}

function addTextBudget(budget: TextBudget, text: string, bytes: number): void {
  addTextBudgetValues(budget, text.length, bytes);
}

function addTextBudgetValues(budget: TextBudget, units: number, bytes: number): void {
  budget.textUnits =
    budget.textUnits > Number.MAX_SAFE_INTEGER - units
      ? Number.MAX_SAFE_INTEGER
      : budget.textUnits + units;
  budget.textBytes =
    budget.textBytes > Number.MAX_SAFE_INTEGER - bytes
      ? Number.MAX_SAFE_INTEGER
      : budget.textBytes + bytes;
}

function addMetadataBudget(budget: TextBudget, value: string): void {
  const bytes = TEXT_ENCODER.encode(value).byteLength;
  budget.metadataBytes =
    budget.metadataBytes > Number.MAX_SAFE_INTEGER - bytes
      ? Number.MAX_SAFE_INTEGER
      : budget.metadataBytes + bytes;
}

function validateVisualSpans(
  spans: readonly NativeVisualSpan[],
  request: NativeCustomSurfaceRenderRequest,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  const ordered = spans.toSorted(
    (left, right) => left.row - right.row || left.column - right.column,
  );
  let previous: NativeVisualSpan | undefined;
  for (const span of ordered) {
    validateVisible(span, request, "native custom surface output", artifactPath, invalidArtifact);
    if (previous !== undefined && previous.row === span.row) {
      const previousEnd = previous.column + previous.width;
      if (span.column < previousEnd) {
        throw invalidArtifact(
          "native custom surface output contains overlapping visual spans",
          artifactPath,
        );
      }
    }
    previous = span;
  }
}

function validateVisible(
  span: NativeVisualSpan,
  request: NativeCustomSurfaceRenderRequest,
  label: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  const clipEndColumn = request.clip.column + request.clip.width;
  const clipEndRow = request.clip.row + request.clip.height;
  if (
    span.row < request.clip.row ||
    span.row >= clipEndRow ||
    span.column < request.clip.column ||
    span.column + span.width > clipEndColumn
  ) {
    throw invalidArtifact(label + " is outside the requested clip", artifactPath);
  }
}

function validateWellFormedText(
  text: string,
  label: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        index += 1;
        continue;
      }
      throw invalidArtifact(label + " contained a lone UTF-16 surrogate", artifactPath);
    }
    if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw invalidArtifact(label + " contained a lone UTF-16 surrogate", artifactPath);
    }
  }
}
