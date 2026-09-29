import type { NativeTerminalObservation } from "./native-public-types.ts";
import {
  hasExactOwnDataProperties,
  isRecord as isNativeRecord,
} from "./host-node-validation-primitives.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

const MAX_NATIVE_FIELD_BYTES = 128;
const NATIVE_FIELD_ENCODER = new TextEncoder();
const UINT64_MAX = 18_446_744_073_709_551_615n;

export function nativeTerminalObservation(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeTerminalObservation | null {
  if (value === null) return null;
  const keys = [
    "route",
    "columns",
    "rows",
    "colorDepth",
    "inputIsTerminal",
    "outputIsTerminal",
    "headless",
    "hostRoute",
    "hostRouteGeneration",
    "hostRouteEpoch",
    "nativeSessionGeneration",
    "nativeRouteGeneration",
    "resizeGeneration",
  ];
  if (!isNativeRecord(value) || !hasExactOwnDataProperties(value, keys)) {
    throw invalidArtifact("the artifact returned an invalid terminal observation", artifactPath);
  }
  const route = value.route;
  const columns = value.columns;
  const rows = value.rows;
  const colorDepth = value.colorDepth;
  const inputIsTerminal = value.inputIsTerminal;
  const outputIsTerminal = value.outputIsTerminal;
  const headless = value.headless;
  const hostRoute = value.hostRoute;
  const hostRouteGeneration = value.hostRouteGeneration;
  const hostRouteEpoch = value.hostRouteEpoch;
  const nativeSessionGeneration = value.nativeSessionGeneration;
  const nativeRouteGeneration = value.nativeRouteGeneration;
  const resizeGeneration = value.resizeGeneration;
  const hostRouteStamp = [hostRoute, hostRouteGeneration, hostRouteEpoch] as const;
  if (
    typeof route !== "string" ||
    route.length === 0 ||
    !isSafeCount(columns) ||
    !isSafeCount(rows) ||
    (colorDepth !== null &&
      colorDepth !== "monochrome" &&
      colorDepth !== "ansi16" &&
      colorDepth !== "ansi256" &&
      colorDepth !== "truecolor") ||
    typeof inputIsTerminal !== "boolean" ||
    typeof outputIsTerminal !== "boolean" ||
    typeof headless !== "boolean" ||
    !isNativeHostRouteStamp(hostRouteStamp) ||
    !isCanonicalUint64(nativeSessionGeneration) ||
    !isNativeField(nativeRouteGeneration) ||
    !isCanonicalUint64(resizeGeneration)
  ) {
    throw invalidArtifact(
      "the artifact returned malformed terminal observation fields",
      artifactPath,
    );
  }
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
  });
}

function isSafeCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isNativeField(value: unknown): value is string {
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

function isNativeHostRouteStamp(
  value: readonly [unknown, unknown, unknown],
): value is readonly [string | null, string | null, string | null] {
  return (
    (value[0] === null && value[1] === null && value[2] === null) ||
    (isNativeField(value[0]) && isNativeField(value[1]) && isNativeField(value[2]))
  );
}

function isCanonicalUint64(value: unknown): value is string {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,19})$/u.test(value)) return false;
  try {
    return BigInt(value) <= UINT64_MAX;
  } catch {
    return false;
  }
}
