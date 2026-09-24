import type { NativeSessionHandle } from "./native-public-types.ts";
import type { NativeSessionValue } from "./native-session-types.ts";
import type { NativeSessionReceiverGuard } from "./native-loaded-session.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;
type NativeHostRouteWitness = NonNullable<
  Parameters<NonNullable<NativeSessionHandle["bindHostRouteWitness"]>>[0]
>;
type NativeVectorGraphicsEvidence = NonNullable<
  ReturnType<NonNullable<NativeSessionHandle["nativeVectorGraphicsEvidence"]>>
>;

const MAX_FIELD_BYTES = 128;
const UINT64_MAX = 18_446_744_073_709_551_615n;
const UTF8 = new TextEncoder();
type NativeMethod = (...args: readonly unknown[]) => unknown;
type NativeMethodLookup =
  | Readonly<{ readonly kind: "absent" }>
  | Readonly<{ readonly kind: "invalid" }>
  | Readonly<{ readonly kind: "found"; readonly method: NativeMethod }>;

export function nativeVectorGraphicsEvidenceMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "bindHostRouteWitness" | "nativeVectorGraphicsEvidence"> {
  const bind = nativeMethod(value, ["bind_host_route_witness", "bindHostRouteWitness"]);
  const read = nativeMethod(value, [
    "native_vector_graphics_evidence",
    "nativeVectorGraphicsEvidence",
  ]);
  if (bind.kind === "absent" && read.kind === "absent") return {};
  if (bind.kind !== "found" || read.kind !== "found") {
    throw invalidArtifact(
      "the artifact exposed an incomplete native graphics evidence API",
      artifactPath,
    );
  }
  return {
    bindHostRouteWitness(this: unknown, witness: NativeHostRouteWitness | null): boolean {
      receiverGuard(this);
      const normalized = hostRouteWitness(witness, artifactPath, invalidArtifact);
      const result: unknown = Reflect.apply(bind.method, value, [normalized]);
      if (typeof result !== "boolean") {
        throw invalidArtifact(
          "the artifact returned an invalid host route binding result",
          artifactPath,
        );
      }
      return result;
    },
    nativeVectorGraphicsEvidence(this: unknown): NativeVectorGraphicsEvidence | null {
      receiverGuard(this);
      return vectorGraphicsEvidence(
        Reflect.apply(read.method, value, []),
        artifactPath,
        invalidArtifact,
      );
    },
  };
}

function nativeMethod(value: object, names: readonly string[]): NativeMethodLookup {
  let found: NativeMethod | undefined;
  for (const name of names) {
    const lookup = nativePropertyDescriptor(value, name);
    if (lookup.kind === "invalid") return lookup;
    if (lookup.kind === "absent") continue;
    if (!("value" in lookup.descriptor) || !isFunction(lookup.descriptor.value)) {
      return { kind: "invalid" };
    }
    found ??= lookup.descriptor.value;
  }
  return found === undefined ? { kind: "absent" } : { kind: "found", method: found };
}

function nativePropertyDescriptor(
  value: object,
  name: string,
):
  | Readonly<{ readonly kind: "absent" }>
  | Readonly<{ readonly kind: "invalid" }>
  | Readonly<{ readonly kind: "found"; readonly descriptor: PropertyDescriptor }> {
  let current: object | null = value;
  try {
    while (current !== null) {
      if (current !== value && Reflect.getPrototypeOf(current) === null) {
        return { kind: "absent" };
      }
      const descriptor = Object.getOwnPropertyDescriptor(current, name);
      if (descriptor !== undefined) return { kind: "found", descriptor };
      current = Reflect.getPrototypeOf(current);
    }
    return { kind: "absent" };
  } catch {
    return { kind: "invalid" };
  }
}

function hostRouteWitness(
  value: NativeHostRouteWitness | null,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeHostRouteWitness | null {
  if (value === null) return null;
  if (!exactDataRecord(value, ["route", "routeGeneration", "epoch"])) {
    throw invalidArtifact("the host route witness was malformed", artifactPath);
  }
  const route = ownValue(value, "route");
  const routeGeneration = ownValue(value, "routeGeneration");
  const epoch = ownValue(value, "epoch");
  if (!isField(route) || !isField(routeGeneration) || !isField(epoch)) {
    throw invalidArtifact("the host route witness had invalid fields", artifactPath);
  }
  return Object.freeze({ route, routeGeneration, epoch });
}

function vectorGraphicsEvidence(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactFailure,
): NativeVectorGraphicsEvidence | null {
  const keys = [
    "route",
    "routeGeneration",
    "epoch",
    "nativeSessionGeneration",
    "nativeRouteGeneration",
    "resizeGeneration",
  ];
  if (value === null) return null;
  if (!exactDataRecord(value, keys)) {
    throw invalidArtifact("the artifact returned malformed native graphics evidence", artifactPath);
  }
  const route = ownValue(value, "route");
  const routeGeneration = ownValue(value, "routeGeneration");
  const epoch = ownValue(value, "epoch");
  const nativeSessionGeneration = ownValue(value, "nativeSessionGeneration");
  const nativeRouteGeneration = ownValue(value, "nativeRouteGeneration");
  const resizeGeneration = ownValue(value, "resizeGeneration");
  if (
    !isField(route) ||
    !isField(routeGeneration) ||
    !isField(epoch) ||
    !isPositiveUint64(nativeSessionGeneration) ||
    !isField(nativeRouteGeneration) ||
    !isUint64(resizeGeneration)
  ) {
    throw invalidArtifact(
      "the artifact returned invalid native graphics evidence fields",
      artifactPath,
    );
  }
  return Object.freeze({
    route,
    routeGeneration,
    epoch,
    nativeSessionGeneration,
    nativeRouteGeneration,
    resizeGeneration,
  });
}

function exactDataRecord(value: unknown, expected: readonly string[]): value is object {
  if (value === null || typeof value !== "object") return false;
  try {
    if (Array.isArray(value)) return false;
    const prototype = Reflect.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    const keys = Reflect.ownKeys(value);
    return (
      keys.length === expected.length &&
      keys.every((key) => typeof key === "string" && expected.includes(key)) &&
      expected.every((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        return descriptor !== undefined && "value" in descriptor;
      })
    );
  } catch {
    return false;
  }
}

function ownValue(value: object, key: string): unknown {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

function isField(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    UTF8.encode(value).byteLength <= MAX_FIELD_BYTES &&
    !hasAsciiControl(value)
  );
}

function isPositiveUint64(value: unknown): value is string {
  return isUint64(value) && value !== "0";
}

function isUint64(value: unknown): value is string {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,19})$/u.test(value)) return false;
  try {
    return BigInt(value) <= UINT64_MAX;
  } catch {
    return false;
  }
}

function hasAsciiControl(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code === undefined || code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isFunction(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === "function";
}
