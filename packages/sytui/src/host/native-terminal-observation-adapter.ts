import type { NativeRenderBackend, NativeTerminalObservation } from "./native-public-types.ts";
import {
  hasExactOwnDataProperties,
  isNonProxyRecord as isNativeRecord,
} from "./host-node-validation-primitives.ts";
import { isSafeCount, isCanonicalUint64 } from "../runtime/guards.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

const MAX_NATIVE_FIELD_BYTES = 128;
const NATIVE_FIELD_ENCODER = new TextEncoder();

const REPLY_KEYS = [
  "terminalVersion",
  "deviceAttributes",
  "secondaryAttributes",
  "graphicsAttributes",
] as const;

type Replies = [string | null, string | null, string | null, string | null];

/** One entry per `REPLY_KEYS`: a bounded answer, or `null` when the terminal gave none. */
function areReplies(values: readonly unknown[]): values is Replies {
  return values.every(isNullableField);
}

/** The fields an artifact may leave out, each with the value that stands for "none". */
function optionalFields(value: Record<string, unknown>) {
  return {
    colorDepth: value.colorDepth ?? null,
    graphicsLossReason: value.graphicsLossReason ?? null,
    paintedBackend: value.paintedBackend ?? null,
    paintedReuploadGeneration: value.paintedReuploadGeneration ?? null,
    picturesPending: value.picturesPending ?? false,
    keyboardProtocol: value.keyboardProtocol ?? false,
    colorScheme: value.colorScheme ?? null,
  };
}

export function nativeTerminalObservation(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeTerminalObservation | null {
  if (value === null) return null;
  if (!isNativeRecord(value)) {
    throw invalidArtifact("the artifact returned an invalid terminal observation", artifactPath);
  }
  const requiredKeys = [
    "route",
    "columns",
    "rows",
    "inputIsTerminal",
    "outputIsTerminal",
    "headless",
    "nativeSessionGeneration",
    "nativeRouteGeneration",
    "resizeGeneration",
    "graphicsReuploadGeneration",
    "renderBackend",
    "graphicsProof",
  ];
  const nullableKeys = [
    "colorDepth",
    "hostRoute",
    "hostRouteGeneration",
    "hostRouteEpoch",
    "graphicsLossReason",
    "paintedBackend",
    "paintedReuploadGeneration",
    "picturesPending",
    "keyboardProtocol",
    "colorScheme",
    ...REPLY_KEYS,
  ];
  const keys = [...requiredKeys, ...nullableKeys.filter((key) => Object.hasOwn(value, key))];
  if (!hasExactOwnDataProperties(value, keys)) {
    throw invalidArtifact("the artifact returned an invalid terminal observation", artifactPath);
  }
  const { route, columns, rows, inputIsTerminal, outputIsTerminal, headless } = value;
  const { hostRoute, hostRouteGeneration, hostRouteEpoch, renderBackend } = value;
  const { nativeSessionGeneration, nativeRouteGeneration } = value;
  const { resizeGeneration, graphicsReuploadGeneration, graphicsProof } = value;
  const {
    colorDepth,
    graphicsLossReason,
    paintedBackend,
    paintedReuploadGeneration,
    picturesPending,
    keyboardProtocol,
    colorScheme,
  } = optionalFields(value);
  const replies = REPLY_KEYS.map((key) => value[key] ?? null);
  const hostRouteStamp = normalizeHostRouteStamp([hostRoute, hostRouteGeneration, hostRouteEpoch]);
  if (
    typeof route !== "string" ||
    route.length === 0 ||
    !isSafeCount(columns) ||
    !isSafeCount(rows) ||
    !isColorDepth(colorDepth) ||
    typeof inputIsTerminal !== "boolean" ||
    typeof outputIsTerminal !== "boolean" ||
    typeof headless !== "boolean" ||
    hostRouteStamp === null ||
    !isCanonicalUint64(nativeSessionGeneration) ||
    !isNativeField(nativeRouteGeneration) ||
    !isCanonicalUint64(resizeGeneration) ||
    !isCanonicalUint64(graphicsReuploadGeneration) ||
    (graphicsProof !== "holding" &&
      graphicsProof !== "pending" &&
      graphicsProof !== "open" &&
      graphicsProof !== "cells") ||
    !isNullableField(graphicsLossReason) ||
    typeof keyboardProtocol !== "boolean" ||
    typeof picturesPending !== "boolean" ||
    !isColorScheme(colorScheme) ||
    !areReplies(replies) ||
    !isRenderBackend(renderBackend) ||
    !isPaintedBackend(paintedBackend) ||
    !isNullableUint64(paintedReuploadGeneration)
  ) {
    throw invalidArtifact(
      "the artifact returned malformed terminal observation fields",
      artifactPath,
    );
  }
  const [terminalVersion, deviceAttributes, secondaryAttributes, graphicsAttributes] = replies;
  return Object.freeze({
    route,
    columns,
    rows,
    colorDepth,
    inputIsTerminal,
    outputIsTerminal,
    headless,
    hostRoute: hostRouteStamp[0],
    hostRouteGeneration: hostRouteStamp[1],
    hostRouteEpoch: hostRouteStamp[2],
    nativeSessionGeneration,
    nativeRouteGeneration,
    resizeGeneration,
    graphicsReuploadGeneration,
    graphicsLossReason,
    graphicsProof,
    renderBackend,
    paintedBackend,
    paintedReuploadGeneration,
    picturesPending,
    terminalVersion,
    keyboardProtocol,
    deviceAttributes,
    secondaryAttributes,
    graphicsAttributes,
    colorScheme,
  });
}

function isColorDepth(value: unknown): value is NativeTerminalObservation["colorDepth"] {
  return (
    value === null ||
    value === "monochrome" ||
    value === "ansi16" ||
    value === "ansi256" ||
    value === "truecolor"
  );
}

function isColorScheme(value: unknown): value is NativeTerminalObservation["colorScheme"] {
  return value === null || value === "dark" || value === "light";
}

function isNullableField(value: unknown): value is string | null {
  return value === null || isNativeField(value);
}

function isNullableUint64(value: unknown): value is string | null {
  return value === null || isCanonicalUint64(value);
}

function isRenderBackend(value: unknown): value is NativeRenderBackend {
  return value === "kitty" || value === "cell";
}

/** `null` until a frame has been painted. */
function isPaintedBackend(value: unknown): value is NativeRenderBackend | null {
  return value === null || isRenderBackend(value);
}

export function isNativeField(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    NATIVE_FIELD_ENCODER.encode(value).byteLength > MAX_NATIVE_FIELD_BYTES
  ) {
    return false;
  }
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code === undefined || code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

function normalizeHostRouteStamp(
  value: readonly [unknown, unknown, unknown],
): readonly [string | null, string | null, string | null] | null {
  const [route, generation, epoch] = value;
  if ([route, generation, epoch].every((field) => field === null || field === undefined)) {
    return [null, null, null];
  }
  if (isNativeField(route) && isNativeField(generation) && isNativeField(epoch)) {
    return [route, generation, epoch];
  }
  return null;
}
