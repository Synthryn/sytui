import type { NativeCustomSurfaceRenderRequest } from "./native-custom-surface-private.ts";
import {
  nativeArray,
  nativeDataProperty,
  nativeRecord,
  type NativeCustomSurfaceRecord,
} from "./native-custom-surface-validation.ts";
import { validateNativeCustomSurfaceOutput } from "./native-custom-surface-output-validation.ts";

type InvalidArtifact = (message: string) => Error;

/** Validate and detach native output before it can be held by a receipt. */
export function nativeCustomSurfaceOutputValue(
  value: NativeCustomSurfaceRecord,
  request: NativeCustomSurfaceRenderRequest,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
): unknown {
  validateNativeCustomSurfaceOutput(value, request, artifactPath, invalidArtifact);
  const field = (key: string): unknown =>
    nativeDataProperty(value, key, artifactPath, invalidArtifact);
  const cells = detachNativeEntries(
    field("cells"),
    false,
    request.limits.maxOutputSpans,
    artifactPath,
    invalidArtifact,
  );
  const runs = detachNativeEntries(
    field("runs"),
    true,
    request.limits.maxOutputSpans,
    artifactPath,
    invalidArtifact,
  );
  const clipped = field("clipped");
  const malformedTextClusters = field("malformedTextClusters");
  const frameHash = field("frameHash");
  const profile = field("profile");
  const columns = field("columns");
  const rows = field("rows");
  const spans = detachNativeSpans(
    field("spans"),
    request.limits.maxOutputSpans,
    artifactPath,
    invalidArtifact,
  );
  const evidence = Object.freeze({ columns, frameHash, profile, rows, spans });
  return Object.freeze({ cells, clipped, evidence, malformedTextClusters, runs });
}

function detachNativeEntries(
  value: unknown,
  isRun: boolean,
  maximum: number,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
): readonly Readonly<Record<string, unknown>>[] {
  const entries = nativeArray(
    value,
    isRun ? "native custom surface runs" : "native custom surface cells",
    maximum,
    artifactPath,
    invalidArtifact,
  );
  return Object.freeze(
    entries.map((entry, index) =>
      Object.freeze(
        detachNativeEntry(
          entry,
          "native custom surface " + (isRun ? "run " : "cell ") + index,
          artifactPath,
          invalidArtifact,
        ),
      ),
    ),
  );
}

function detachNativeEntry(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
): Readonly<Record<string, unknown>> {
  const entry = nativeRecord(value, label, artifactPath, invalidArtifact);
  const field = (key: string): unknown =>
    nativeDataProperty(entry, key, artifactPath, invalidArtifact);
  const style = field("style");
  const semanticOwner = field("semanticOwner");
  const hitOwner = field("hitOwner");
  return {
    column: field("column"),
    ...(hitOwner === undefined ? {} : { hitOwner }),
    row: field("row"),
    ...(semanticOwner === undefined || semanticOwner === null ? {} : { semanticOwner }),
    ...(style === undefined || style === null
      ? {}
      : { style: detachNativeStyle(style, artifactPath, invalidArtifact) }),
    text: field("text"),
    width: field("width"),
  };
}

function detachNativeStyle(
  value: unknown,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
): Readonly<Record<string, unknown>> {
  const style = nativeRecord(value, "native custom surface style", artifactPath, invalidArtifact);
  const field = (key: string): unknown =>
    nativeDataProperty(style, key, artifactPath, invalidArtifact);
  const rawAttributes = field("attributes");
  const attributes =
    rawAttributes === undefined || rawAttributes === null
      ? Object.freeze([])
      : Object.freeze([
          ...nativeArray(
            rawAttributes,
            "native custom surface style attributes",
            5,
            artifactPath,
            invalidArtifact,
          ),
        ]);
  const background = field("background");
  const foreground = field("foreground");
  return Object.freeze({
    attributes,
    ...(background === undefined || background === null ? {} : { background }),
    ...(foreground === undefined || foreground === null ? {} : { foreground }),
  });
}

function detachNativeSpans(
  value: unknown,
  maximum: number,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
): readonly Readonly<Record<string, unknown>>[] {
  const spans = nativeArray(
    value,
    "native custom surface spans",
    maximum,
    artifactPath,
    invalidArtifact,
  );
  return Object.freeze(
    spans.map((spanValue, index) => {
      const span = nativeRecord(
        spanValue,
        "native custom surface span " + index,
        artifactPath,
        invalidArtifact,
      );
      const field = (key: string): unknown =>
        nativeDataProperty(span, key, artifactPath, invalidArtifact);
      return Object.freeze({
        column: field("column"),
        row: field("row"),
        text: field("text"),
        width: field("width"),
      });
    }),
  );
}
