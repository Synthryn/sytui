import { types as nodeTypes } from "node:util";
import { createHash } from "node:crypto";
import { sha256Text } from "../../../src/spec/index.ts";

export const CAPTURE_PROVENANCE_SCHEMA = "sytui.capture-provenance:0.1" as const;
export const CAPTURE_EVIDENCE_SCHEMA = CAPTURE_PROVENANCE_SCHEMA;

export type CaptureRenderRoute = "cell" | "synthetic" | "kitty-rich";
export type CaptureScreenshotKind = "cell" | "pixel";
export type CaptureSgrDepth = "none" | "ansi16" | "ansi256" | "truecolor";
export type CaptureMuxName = "none" | "tmux" | "zellij" | "screen";

export interface CaptureEnvironment {
  readonly TERM: string;
  readonly COLORTERM: string | null;
  readonly NO_COLOR: boolean;
}

export interface CaptureTerminal {
  readonly name: string;
  readonly version: string;
}

export interface CaptureMux {
  readonly name: CaptureMuxName;
  readonly version: string | null;
  readonly passthrough: boolean;
  readonly passthroughEvidence: string | null;
}

export interface CaptureFontGeometry {
  readonly family: string;
  readonly size: number;
}

export interface CaptureCellGeometry {
  readonly width: number;
  readonly height: number;
}

export interface CapturePixelGeometry {
  readonly font: CaptureFontGeometry;
  readonly cell: CaptureCellGeometry;
}

export interface CaptureKittyPayloadMarkers {
  readonly start: string;
  readonly end: string;
  readonly payloadHash: string;
}

export interface CaptureGraphicsWitness {
  readonly kind: "kitty";
  readonly frame: string;
  readonly screenshotHash: string;
}

export interface CaptureLiveness {
  readonly alive: true;
  readonly state: string;
  readonly assertions: readonly string[];
}

export interface CaptureScreenshot {
  readonly kind: CaptureScreenshotKind;
  readonly command?: string;
  readonly chrome?: string;
}

export interface CaptureProvenance {
  readonly schema: typeof CAPTURE_PROVENANCE_SCHEMA;
  readonly renderRoute: CaptureRenderRoute;
  readonly screenshotHash: string;
  readonly screenshot: CaptureScreenshot;
  readonly environment: CaptureEnvironment;
  readonly terminal: CaptureTerminal;
  readonly mux: CaptureMux;
  readonly actualSgrDepth: CaptureSgrDepth;
  readonly liveness: CaptureLiveness;
  readonly rawKittyPayloadHash?: string;
  readonly pixelGeometry?: CapturePixelGeometry;
  readonly graphicsWitness?: CaptureGraphicsWitness;
  readonly rawKittyPayloadMarkers?: CaptureKittyPayloadMarkers;
}

export interface SyntheticCaptureProvenance {
  readonly schema: typeof CAPTURE_PROVENANCE_SCHEMA;
  readonly renderRoute: "synthetic";
  readonly screenshotHash: string;
  readonly rawKittyPayloadHash: null;
  readonly graphicsWitnessHash: null;
  readonly cellGeometry: CaptureCellGeometry;
}

export type CaptureEvidence = CaptureProvenance;

export class CaptureProvenanceValidationError extends Error {
  readonly code = "SYTUI_CAPTURE_PROVENANCE_INVALID" as const;
  readonly field: string;

  constructor(field: string, message: string) {
    super(`${field}: ${message}`);
    this.name = "CaptureProvenanceValidationError";
    this.field = field;
  }
}

/**
 * Validate metadata attached to a screenshot or terminal capture.
 *
 * This helper does not inspect pixels or open a terminal. It only admits a
 * claim when the route and the observations needed to support that claim are
 * present in the same evidence record.
 */
export function validateCaptureProvenance(value: unknown): CaptureProvenance {
  const record = readRecord(value, "capture");
  if (record.schema !== CAPTURE_PROVENANCE_SCHEMA) {
    invalid("schema", `must equal ${CAPTURE_PROVENANCE_SCHEMA}`);
  }
  const renderRoute = readRoute(record.renderRoute);
  const screenshotHash = readSha256(record.screenshotHash, "screenshotHash");
  const screenshot = readScreenshot(record.screenshot, renderRoute);
  const environment = readEnvironment(record.environment);
  const terminal = readTerminal(record.terminal);
  const mux = readMux(record.mux);
  const actualSgrDepth = readSgrDepth(record.actualSgrDepth);
  const liveness = readLiveness(record.liveness);
  const pixelGeometry =
    screenshot.kind === "pixel" ? readPixelGeometry(record.pixelGeometry) : undefined;
  const graphicsWitness = optionalGraphicsWitness(record.graphicsWitness, screenshotHash);
  const rawKittyPayloadMarkers = optionalKittyMarkers(record.rawKittyPayloadMarkers);
  const rawKittyPayloadHash =
    record.rawKittyPayloadHash === undefined
      ? undefined
      : readSha256(record.rawKittyPayloadHash, "rawKittyPayloadHash");

  if (environment.NO_COLOR && actualSgrDepth !== "none") {
    invalid("actualSgrDepth", "NO_COLOR captures must report none");
  }
  if (renderRoute === "cell" && screenshot.kind !== "cell") {
    invalid("screenshot.kind", "cell routes cannot claim pixel screenshots");
  }
  if (renderRoute === "kitty-rich") {
    if (screenshot.kind !== "pixel") invalid("screenshot.kind", "kitty-rich requires pixels");
    if (graphicsWitness === undefined) {
      invalid("graphicsWitness", "kitty-rich requires a graphics witness");
    }
    if (rawKittyPayloadMarkers === undefined) {
      invalid("rawKittyPayloadMarkers", "kitty-rich requires raw Kitty markers");
    }
    if (rawKittyPayloadHash === undefined) {
      invalid("rawKittyPayloadHash", "kitty-rich requires a raw payload hash");
    }
    if (rawKittyPayloadHash !== rawKittyPayloadMarkers.payloadHash) {
      invalid("rawKittyPayloadHash", "must match rawKittyPayloadMarkers.payloadHash");
    }
    if (mux.name === "tmux" && !mux.passthrough) {
      invalid("mux.passthrough", "tmux Kitty claims require passthrough evidence");
    }
    if (mux.name === "tmux" && mux.passthroughEvidence === null) {
      invalid("mux.passthroughEvidence", "tmux Kitty claims require passthrough evidence");
    }
    if (mux.name === "tmux" && !isSha256(mux.passthroughEvidence)) {
      invalid("mux.passthroughEvidence", "tmux Kitty claims require a verifiable evidence hash");
    }
    if (hasFreezeFullChrome(screenshot)) {
      invalid("screenshot.chrome", "Freeze -c full chrome is not physical evidence");
    }
  }

  return Object.freeze({
    actualSgrDepth,
    environment,
    ...(graphicsWitness === undefined ? {} : { graphicsWitness }),
    liveness,
    mux,
    ...(pixelGeometry === undefined ? {} : { pixelGeometry }),
    ...(rawKittyPayloadMarkers === undefined ? {} : { rawKittyPayloadMarkers }),
    ...(rawKittyPayloadHash === undefined ? {} : { rawKittyPayloadHash }),
    renderRoute,
    schema: CAPTURE_PROVENANCE_SCHEMA,
    screenshotHash,
    screenshot,
    terminal,
  });
}

/** Hash raw terminal bytes without lossy text decoding. */
export function hashCaptureBytes(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Derive Kitty framing markers and a byte hash from one raw output buffer. */
export function createKittyPayloadMarkers(value: Uint8Array): CaptureKittyPayloadMarkers {
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(value);
  const start = "\u001b_G";
  const end = "\u001b\\";
  if (!raw.includes(start) || !raw.includes(end)) {
    invalid("rawKittyPayload", "must contain Kitty start and end markers");
  }
  return Object.freeze({ end, payloadHash: hashCaptureBytes(value), start });
}

/** Provenance emitted by the deterministic diagnostic PNG producer. */
export function createSyntheticCaptureProvenance(
  base64: string,
  cellWidth: number,
  cellHeight: number,
): SyntheticCaptureProvenance {
  const screenshotHash = readSha256(base64Hash(base64), "screenshotHash");
  const width = readPositiveNumber(cellWidth, "cellGeometry.width");
  const height = readPositiveNumber(cellHeight, "cellGeometry.height");
  return Object.freeze({
    cellGeometry: Object.freeze({ height, width }),
    graphicsWitnessHash: null,
    rawKittyPayloadHash: null,
    renderRoute: "synthetic",
    schema: CAPTURE_PROVENANCE_SCHEMA,
    screenshotHash,
  });
}

/** Assertion form for callers that only need to gate evidence admission. */
export function assertCaptureProvenance(value: unknown): asserts value is CaptureProvenance {
  validateCaptureProvenance(value);
}

export function validateCaptureEvidence(
  value: unknown,
): CaptureProvenance | SyntheticCaptureProvenance {
  const record = readRecord(value, "capture");
  if (record.kind === "png" && record.provenance !== undefined) {
    return validateSyntheticCapture(record);
  }
  return validateCaptureProvenance(value);
}

export function assertCaptureEvidence(
  value: unknown,
): asserts value is CaptureProvenance | SyntheticCaptureProvenance {
  validateCaptureEvidence(value);
}

export { CaptureProvenanceValidationError as CaptureEvidenceValidationError };

function validateSyntheticCapture(
  record: Readonly<Record<string, unknown>>,
): SyntheticCaptureProvenance {
  if (record.schema !== "sytui.visual-capture:0.1") {
    invalid("schema", "must equal sytui.visual-capture:0.1");
  }
  const base64 = readText(record.base64, "base64");
  const artifactHash = readSha256(record.artifactHash, "artifactHash");
  if (sha256Text(base64) !== artifactHash) invalid("artifactHash", "must match base64");
  if (record.renderRoute !== "synthetic") {
    invalid("renderRoute", "diagnostic PNGs must be labeled synthetic");
  }
  const provenance = readSyntheticProvenance(record.provenance);
  if (provenance.screenshotHash !== artifactHash) {
    invalid("provenance.screenshotHash", "must match artifactHash");
  }
  return provenance;
}

function readSyntheticProvenance(value: unknown): SyntheticCaptureProvenance {
  const record = readRecord(value, "provenance");
  if (record.schema !== CAPTURE_PROVENANCE_SCHEMA) {
    invalid("provenance.schema", `must equal ${CAPTURE_PROVENANCE_SCHEMA}`);
  }
  if (record.renderRoute !== "synthetic") {
    invalid("provenance.renderRoute", "must be synthetic");
  }
  const screenshotHash = readSha256(record.screenshotHash, "provenance.screenshotHash");
  if (record.rawKittyPayloadHash !== null) {
    invalid("provenance.rawKittyPayloadHash", "synthetic captures cannot claim Kitty bytes");
  }
  if (record.graphicsWitnessHash !== null) {
    invalid("provenance.graphicsWitnessHash", "synthetic captures cannot claim graphics");
  }
  const cell = readRecord(record.cellGeometry, "provenance.cellGeometry");
  const width = readPositiveNumber(cell.width, "provenance.cellGeometry.width");
  const height = readPositiveNumber(cell.height, "provenance.cellGeometry.height");
  return Object.freeze({
    cellGeometry: Object.freeze({ height, width }),
    graphicsWitnessHash: null,
    rawKittyPayloadHash: null,
    renderRoute: "synthetic",
    schema: CAPTURE_PROVENANCE_SCHEMA,
    screenshotHash,
  });
}

function readRecord(value: unknown, field: string): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) invalid(field, "must be a plain object");
  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    nodeTypes.isProxy(value)
  ) {
    return false;
  }
  try {
    const prototype: object | null = Reflect.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

function readRoute(value: unknown): CaptureRenderRoute {
  if (value === "cell" || value === "synthetic" || value === "kitty-rich") return value;
  return invalid("renderRoute", "must be cell, synthetic, or kitty-rich");
}

function readScreenshot(value: unknown, route: CaptureRenderRoute): CaptureScreenshot {
  if (value === undefined)
    return Object.freeze({ kind: route === "kitty-rich" ? "pixel" : "cell" });
  const record = readRecord(value, "screenshot");
  if (record.kind !== "cell" && record.kind !== "pixel") {
    invalid("screenshot.kind", "must be cell or pixel");
  }
  const screenshot: CaptureScreenshot = {
    kind: record.kind,
    ...(record.command === undefined
      ? {}
      : { command: readText(record.command, "screenshot.command") }),
    ...(record.chrome === undefined
      ? {}
      : { chrome: readText(record.chrome, "screenshot.chrome") }),
  };
  return Object.freeze(screenshot);
}

function readEnvironment(value: unknown): CaptureEnvironment {
  const record = readRecord(value, "environment");
  const term = readText(record.TERM, "environment.TERM");
  const colorterm = record.COLORTERM;
  if (colorterm !== null && typeof colorterm !== "string") {
    invalid("environment.COLORTERM", "must be a string or null");
  }
  if (typeof record.NO_COLOR !== "boolean") invalid("environment.NO_COLOR", "must be boolean");
  return Object.freeze({ COLORTERM: colorterm, NO_COLOR: record.NO_COLOR, TERM: term });
}

function readTerminal(value: unknown): CaptureTerminal {
  const record = readRecord(value, "terminal");
  return Object.freeze({
    name: readText(record.name, "terminal.name"),
    version: readVersion(record.version, "terminal.version"),
  });
}

function readMux(value: unknown): CaptureMux {
  const record = readRecord(value, "mux");
  const name = record.name;
  if (name !== "none" && name !== "tmux" && name !== "zellij" && name !== "screen") {
    invalid("mux.name", "must be none, tmux, zellij, or screen");
  }
  const version = record.version;
  if (version !== null && typeof version !== "string")
    invalid("mux.version", "must be a string or null");
  if (name !== "none" && (version === null || version.length === 0)) {
    invalid("mux.version", "a multiplexer version is required");
  }
  const knownVersion = version === null ? null : readVersion(version, "mux.version");
  if (typeof record.passthrough !== "boolean") invalid("mux.passthrough", "must be boolean");
  const passthroughEvidence = record.passthroughEvidence;
  if (passthroughEvidence !== null && typeof passthroughEvidence !== "string") {
    invalid("mux.passthroughEvidence", "must be a string or null");
  }
  return Object.freeze({
    name,
    passthrough: record.passthrough,
    passthroughEvidence,
    version: knownVersion,
  });
}

function readSgrDepth(value: unknown): CaptureSgrDepth {
  if (value === "none" || value === "ansi16" || value === "ansi256" || value === "truecolor") {
    return value;
  }
  return invalid("actualSgrDepth", "must be none, ansi16, ansi256, or truecolor");
}

function readLiveness(value: unknown): CaptureLiveness {
  const record = readRecord(value, "liveness");
  if (record.alive !== true) invalid("liveness.alive", "must be true");
  const state = readText(record.state, "liveness.state");
  if (!Array.isArray(record.assertions) || record.assertions.length === 0) {
    invalid("liveness.assertions", "must contain a state assertion");
  }
  const assertions = record.assertions.map((assertion, index) =>
    readText(assertion, `liveness.assertions[${String(index)}]`),
  );
  return Object.freeze({ alive: true, assertions: Object.freeze(assertions), state });
}

function readPixelGeometry(value: unknown): CapturePixelGeometry {
  const record = readRecord(value, "pixelGeometry");
  const font = readRecord(record.font, "pixelGeometry.font");
  const cell = readRecord(record.cell, "pixelGeometry.cell");
  const size = readPositiveNumber(font.size, "pixelGeometry.font.size");
  const width = readPositiveNumber(cell.width, "pixelGeometry.cell.width");
  const height = readPositiveNumber(cell.height, "pixelGeometry.cell.height");
  return Object.freeze({
    cell: Object.freeze({ height, width }),
    font: Object.freeze({ family: readText(font.family, "pixelGeometry.font.family"), size }),
  });
}

function optionalGraphicsWitness(
  value: unknown,
  screenshotHash: string,
): CaptureGraphicsWitness | undefined {
  if (value === undefined) return undefined;
  const record = readRecord(value, "graphicsWitness");
  if (record.kind !== "kitty") invalid("graphicsWitness.kind", "must be kitty");
  const witnessHash = readSha256(record.screenshotHash, "graphicsWitness.screenshotHash");
  if (witnessHash !== screenshotHash) {
    invalid("graphicsWitness.screenshotHash", "must match screenshotHash");
  }
  return Object.freeze({
    frame: readText(record.frame, "graphicsWitness.frame"),
    kind: "kitty",
    screenshotHash: witnessHash,
  });
}

function optionalKittyMarkers(value: unknown): CaptureKittyPayloadMarkers | undefined {
  if (value === undefined) return undefined;
  const record = readRecord(value, "rawKittyPayloadMarkers");
  const start = readText(record.start, "rawKittyPayloadMarkers.start");
  const end = readText(record.end, "rawKittyPayloadMarkers.end");
  const payloadHash = readSha256(record.payloadHash, "rawKittyPayloadMarkers.payloadHash");
  if (!start.includes("\u001b_G")) invalid("rawKittyPayloadMarkers.start", "must include ESC_G");
  if (!end.includes("\u001b\\")) invalid("rawKittyPayloadMarkers.end", "must include ESC\\");
  return Object.freeze({ end, payloadHash, start });
}

function hasFreezeFullChrome(screenshot: CaptureScreenshot): boolean {
  const values = [screenshot.command, screenshot.chrome];
  return values.some((value) => value !== undefined && /\bFreeze\s+-c\s+full\b/iu.test(value));
}

function readText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) invalid(field, "must be non-empty text");
  return value;
}

function readSha256(value: unknown, field: string): string {
  if (!isSha256(value)) invalid(field, "must be a SHA-256 hash");
  return value;
}

function readVersion(value: unknown, field: string): string {
  const version = readText(value, field);
  if (/^(?:unknown|unavailable|none|n\/a)$/iu.test(version)) {
    invalid(field, "must be an observed version");
  }
  if (!/^v?\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?$/u.test(version)) {
    invalid(field, "must be a recognized numeric version");
  }
  return version;
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function base64Hash(value: string): string {
  if (value.length === 0) invalid("base64", "must be non-empty text");
  return sha256Text(value);
}

function readPositiveNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    invalid(field, "must be a positive number");
  }
  return value;
}

function invalid(field: string, message: string): never {
  throw new CaptureProvenanceValidationError(field, message);
}
