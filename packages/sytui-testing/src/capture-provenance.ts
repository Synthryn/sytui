import { types as nodeTypes } from "node:util";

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
}

export interface CaptureGraphicsWitness {
  readonly kind: "kitty";
  readonly frame: string;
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
  readonly screenshot: CaptureScreenshot;
  readonly environment: CaptureEnvironment;
  readonly terminal: CaptureTerminal;
  readonly mux: CaptureMux;
  readonly actualSgrDepth: CaptureSgrDepth;
  readonly liveness: CaptureLiveness;
  readonly pixelGeometry?: CapturePixelGeometry;
  readonly graphicsWitness?: CaptureGraphicsWitness;
  readonly rawKittyPayloadMarkers?: CaptureKittyPayloadMarkers;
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
  const renderRoute = readRoute(record.renderRoute);
  const screenshot = readScreenshot(record.screenshot, renderRoute);
  const environment = readEnvironment(record.environment);
  const terminal = readTerminal(record.terminal);
  const mux = readMux(record.mux);
  const actualSgrDepth = readSgrDepth(record.actualSgrDepth);
  const liveness = readLiveness(record.liveness);
  const pixelGeometry =
    screenshot.kind === "pixel" ? readPixelGeometry(record.pixelGeometry) : undefined;
  const graphicsWitness = optionalGraphicsWitness(record.graphicsWitness);
  const rawKittyPayloadMarkers = optionalKittyMarkers(record.rawKittyPayloadMarkers);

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
    if (mux.name === "tmux" && !mux.passthrough) {
      invalid("mux.passthrough", "tmux Kitty claims require passthrough evidence");
    }
    if (mux.name === "tmux" && mux.passthroughEvidence === null) {
      invalid("mux.passthroughEvidence", "tmux Kitty claims require passthrough evidence");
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
    renderRoute,
    schema: CAPTURE_PROVENANCE_SCHEMA,
    screenshot,
    terminal,
  });
}

/** Assertion form for callers that only need to gate evidence admission. */
export function assertCaptureProvenance(value: unknown): asserts value is CaptureProvenance {
  validateCaptureProvenance(value);
}

export const validateCaptureEvidence = validateCaptureProvenance;
export const assertCaptureEvidence = assertCaptureProvenance;
export { CaptureProvenanceValidationError as CaptureEvidenceValidationError };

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
  invalid("renderRoute", "must be cell, synthetic, or kitty-rich");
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
    version: readText(record.version, "terminal.version"),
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
  if (typeof record.passthrough !== "boolean") invalid("mux.passthrough", "must be boolean");
  const passthroughEvidence = record.passthroughEvidence;
  if (passthroughEvidence !== null && typeof passthroughEvidence !== "string") {
    invalid("mux.passthroughEvidence", "must be a string or null");
  }
  return Object.freeze({
    name,
    passthrough: record.passthrough,
    passthroughEvidence,
    version,
  });
}

function readSgrDepth(value: unknown): CaptureSgrDepth {
  if (value === "none" || value === "ansi16" || value === "ansi256" || value === "truecolor") {
    return value;
  }
  invalid("actualSgrDepth", "must be none, ansi16, ansi256, or truecolor");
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

function optionalGraphicsWitness(value: unknown): CaptureGraphicsWitness | undefined {
  if (value === undefined) return undefined;
  const record = readRecord(value, "graphicsWitness");
  if (record.kind !== "kitty") invalid("graphicsWitness.kind", "must be kitty");
  return Object.freeze({ frame: readText(record.frame, "graphicsWitness.frame"), kind: "kitty" });
}

function optionalKittyMarkers(value: unknown): CaptureKittyPayloadMarkers | undefined {
  if (value === undefined) return undefined;
  const record = readRecord(value, "rawKittyPayloadMarkers");
  const start = readText(record.start, "rawKittyPayloadMarkers.start");
  const end = readText(record.end, "rawKittyPayloadMarkers.end");
  if (!start.includes("\u001b_G")) invalid("rawKittyPayloadMarkers.start", "must include ESC_G");
  if (!end.includes("\u001b\\")) invalid("rawKittyPayloadMarkers.end", "must include ESC\\");
  return Object.freeze({ end, start });
}

function hasFreezeFullChrome(screenshot: CaptureScreenshot): boolean {
  const values = [screenshot.command, screenshot.chrome];
  return values.some((value) => value !== undefined && /\bFreeze\s+-c\s+full\b/u.test(value));
}

function readText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) invalid(field, "must be non-empty text");
  return value;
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
