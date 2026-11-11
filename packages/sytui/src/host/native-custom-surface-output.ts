import type { NativeCustomSurfaceRenderRequest } from "./native-custom-surface-private.ts";
import {
  nativeArray,
  nativeDataAlias,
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
  validateNativeCustomSurfaceOutput(value, request, artifactPath, (message, _path) =>
    invalidArtifact(message),
  );
  const cells = detachNativeEntries(
    nativeDataProperty(value, "cells", artifactPath, (message, _path) => invalidArtifact(message)),
    false,
    request.limits.maxOutputSpans,
    artifactPath,
    invalidArtifact,
  );
  const runs = detachNativeEntries(
    nativeDataProperty(value, "runs", artifactPath, (message, _path) => invalidArtifact(message)),
    true,
    request.limits.maxOutputSpans,
    artifactPath,
    invalidArtifact,
  );
  const clipped = nativeDataProperty(value, "clipped", artifactPath, (message, _path) =>
    invalidArtifact(message),
  );
  const malformedTextClusters = nativeDataAlias(
    value,
    "malformedTextClusters",
    "malformed_text_clusters",
    artifactPath,
    (message, _path) => invalidArtifact(message),
  );
  const frameHash = nativeDataAlias(
    value,
    "frameHash",
    "frame_hash",
    artifactPath,
    (message, _path) => invalidArtifact(message),
  );
  const profile = nativeDataProperty(value, "profile", artifactPath, (message, _path) =>
    invalidArtifact(message),
  );
  const columns = nativeDataProperty(value, "columns", artifactPath, (message, _path) =>
    invalidArtifact(message),
  );
  const rows = nativeDataProperty(value, "rows", artifactPath, (message, _path) =>
    invalidArtifact(message),
  );
  const spans = detachNativeSpans(
    nativeDataProperty(value, "spans", artifactPath, (message, _path) => invalidArtifact(message)),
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
    (message, _path) => invalidArtifact(message),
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
  const entry = nativeRecord(value, label, artifactPath, (message, _path) =>
    invalidArtifact(message),
  );
  const style = nativeDataProperty(entry, "style", artifactPath, (message, _path) =>
    invalidArtifact(message),
  );
  const semanticOwner = nativeDataAlias(
    entry,
    "semanticOwner",
    "semantic_owner",
    artifactPath,
    (message, _path) => invalidArtifact(message),
  );
  const hitOwner = nativeDataAlias(entry, "hitOwner", "hit_owner", artifactPath, (message, _path) =>
    invalidArtifact(message),
  );
  return {
    column: nativeDataProperty(entry, "column", artifactPath, (message, _path) =>
      invalidArtifact(message),
    ),
    ...(hitOwner === undefined ? {} : { hitOwner }),
    row: nativeDataProperty(entry, "row", artifactPath, (message, _path) =>
      invalidArtifact(message),
    ),
    ...(semanticOwner === undefined || semanticOwner === null ? {} : { semanticOwner }),
    ...(style === undefined || style === null
      ? {}
      : { style: detachNativeStyle(style, artifactPath, invalidArtifact) }),
    text: nativeDataProperty(entry, "text", artifactPath, (message, _path) =>
      invalidArtifact(message),
    ),
    width: nativeDataProperty(entry, "width", artifactPath, (message, _path) =>
      invalidArtifact(message),
    ),
  };
}

function detachNativeStyle(
  value: unknown,
  artifactPath: string,
  invalidArtifact: InvalidArtifact,
): Readonly<Record<string, unknown>> {
  const style = nativeRecord(value, "native custom surface style", artifactPath, (message, _path) =>
    invalidArtifact(message),
  );
  const rawAttributes = nativeDataProperty(style, "attributes", artifactPath, (message, _path) =>
    invalidArtifact(message),
  );
  const attributes =
    rawAttributes === undefined || rawAttributes === null
      ? Object.freeze([])
      : Object.freeze([
          ...nativeArray(
            rawAttributes,
            "native custom surface style attributes",
            5,
            artifactPath,
            (message, _path) => invalidArtifact(message),
          ),
        ]);
  const background = nativeDataProperty(style, "background", artifactPath, (message, _path) =>
    invalidArtifact(message),
  );
  const foreground = nativeDataProperty(style, "foreground", artifactPath, (message, _path) =>
    invalidArtifact(message),
  );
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
    (message, _path) => invalidArtifact(message),
  );
  return Object.freeze(
    spans.map((spanValue, index) => {
      const span = nativeRecord(
        spanValue,
        "native custom surface span " + index,
        artifactPath,
        (message, _path) => invalidArtifact(message),
      );
      return Object.freeze({
        column: nativeDataProperty(span, "column", artifactPath, (message, _path) =>
          invalidArtifact(message),
        ),
        row: nativeDataProperty(span, "row", artifactPath, (message, _path) =>
          invalidArtifact(message),
        ),
        text: nativeDataProperty(span, "text", artifactPath, (message, _path) =>
          invalidArtifact(message),
        ),
        width: nativeDataProperty(span, "width", artifactPath, (message, _path) =>
          invalidArtifact(message),
        ),
      });
    }),
  );
}
