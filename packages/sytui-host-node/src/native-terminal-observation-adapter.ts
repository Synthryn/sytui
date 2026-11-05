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
  ];
  const nullableKeys = ["colorDepth", "hostRoute", "hostRouteGeneration", "hostRouteEpoch"];
  const keys = [...requiredKeys, ...nullableKeys.filter((key) => Object.hasOwn(value, key))];
  if (!hasExactOwnDataProperties(value, keys)) {
    throw invalidArtifact("the artifact returned an invalid terminal observation", artifactPath);
  }
  const route = value.route;
  const columns = value.columns;
  const rows = value.rows;
  const colorDepth = value.colorDepth ?? null;
  const inputIsTerminal = value.inputIsTerminal;
  const outputIsTerminal = value.outputIsTerminal;
  const headless = value.headless;
  const hostRoute = value.hostRoute;
  const hostRouteGeneration = value.hostRouteGeneration;
  const hostRouteEpoch = value.hostRouteEpoch;
  const nativeSessionGeneration = value.nativeSessionGeneration;
  const nativeRouteGeneration = value.nativeRouteGeneration;
  const resizeGeneration = value.resizeGeneration;
  const graphicsReuploadGeneration = value.graphicsReuploadGeneration;
  const renderBackend = value.renderBackend;
  const hostRouteStamp = normalizeHostRouteStamp([hostRoute, hostRouteGeneration, hostRouteEpoch]);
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
    hostRouteStamp === null ||
    !isCanonicalUint64(nativeSessionGeneration) ||
    !isNativeField(nativeRouteGeneration) ||
    !isCanonicalUint64(resizeGeneration) ||
    !isCanonicalUint64(graphicsReuploadGeneration) ||
    (renderBackend !== "kitty" && renderBackend !== "cell")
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
    graphicsReuploadGeneration,
    renderBackend,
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

function isCanonicalUint64(value: unknown): value is string {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,19})$/u.test(value)) return false;
  try {
    return BigInt(value) <= UINT64_MAX;
  } catch {
    return false;
  }
}
