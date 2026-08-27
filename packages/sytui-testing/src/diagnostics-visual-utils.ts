import type { ComponentTestOutput } from "./component-renderer-types.ts";
import { diagnosticContext, isRecord } from "./diagnostics-shared.ts";
import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import { redactText } from "./privacy.ts";
import type { ScenarioRunnerResult } from "./types.ts";
import type { VisualInspectorColorDepth } from "./diagnostics-visual-types.ts";

export const MAX_VISUAL_COORDINATE = 1_000_000;
const MAX_VISUAL_TEXT = 256;
const COLOR_DEPTHS: readonly VisualInspectorColorDepth[] = Object.freeze([
  "monochrome",
  "ansi16",
  "ansi256",
  "truecolor",
]);

export function isInspectableOutput(value: unknown): value is ComponentTestOutput {
  if (!isRecord(value)) return false;
  try {
    const frame = value.frame;
    const scene = value.scene;
    const rendered = value.rendered;
    const interaction = value.interaction;
    const native = value.native;
    return (
      isRecord(frame) &&
      Array.isArray(frame.spans) &&
      Array.isArray(frame.styles) &&
      Array.isArray(frame.links) &&
      isRecord(scene) &&
      Array.isArray(scene.nodes) &&
      Array.isArray(scene.roots) &&
      Array.isArray(scene.surfaces) &&
      isRecord(rendered) &&
      isRecord(rendered.layout) &&
      isRecord(rendered.styleEnvironment) &&
      isRecord(rendered.theme) &&
      isRecord(interaction) &&
      Array.isArray(interaction.focusOrder) &&
      Array.isArray(interaction.focusScopes) &&
      Array.isArray(interaction.hitRegions) &&
      Array.isArray(interaction.parents) &&
      Array.isArray(interaction.targets) &&
      isRecord(value.semantic) &&
      isRecord(native) &&
      native.output instanceof Uint8Array
    );
  } catch {
    return false;
  }
}

export function visualFailure(received: string): ScenarioRunnerResult<never> {
  return scenarioFailure(
    "SYTUI_DIAGNOSTIC_INVALID",
    "invalid-input",
    ["a bounded read-only visual inspector input"],
    [received],
    "provide the immutable output and queue snapshot returned by the test harness",
    null,
    diagnosticContext("diagnostics.inspect"),
  );
}

export function isColorDepth(value: unknown): value is VisualInspectorColorDepth {
  return typeof value === "string" && COLOR_DEPTHS.some((candidate) => candidate === value);
}

export function isBoundedInteger(
  value: unknown,
  minimum: number,
  maximum: number,
): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}

export function boundedOptionalInteger(
  value: unknown,
  minimum: number,
  maximum: number,
): ScenarioRunnerResult<number | undefined> {
  if (value === undefined) return scenarioSuccess(undefined);
  return isBoundedInteger(value, minimum, maximum)
    ? scenarioSuccess(value)
    : visualFailure("visual inspector option is outside its bounded range");
}

export function boundedArrayLength(values: readonly unknown[], limit: number): number {
  return Number.isSafeInteger(values.length) && values.length > 0
    ? Math.min(values.length, limit)
    : 0;
}

export function boundedCoordinate(value: number): number {
  return Number.isFinite(value)
    ? Math.min(MAX_VISUAL_COORDINATE, Math.max(0, Math.round(value)))
    : 0;
}

export function boundedTextLength(value: string): number {
  return Math.min(MAX_VISUAL_TEXT, Math.max(0, value.length));
}

export function safeIdentifier(value: string): string {
  return redactText(value, "full").slice(0, MAX_VISUAL_TEXT);
}

export function idText(value: string | bigint | number): string {
  try {
    return safeIdentifier(typeof value === "string" ? value : value.toString(10));
  } catch {
    return "<redacted>";
  }
}

export function safeText(value: string): string {
  return redactText(value, "full").slice(0, MAX_VISUAL_TEXT);
}

export function safeColor(value: string): string {
  const color = safeText(value);
  if (
    /^(?:default|black|red|green|yellow|blue|magenta|cyan|white|bright-(?:black|red|green|yellow|blue|magenta|cyan|white)|ansi16[-:][A-Za-z-]+|ansi256[-:][0-9]{1,3}|(?:truecolor|rgb)[-:][0-9a-f]{6})$/iu.test(
      color,
    )
  ) {
    return color;
  }
  return "<redacted>";
}
