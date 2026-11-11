import { createHash } from "node:crypto";

const REFLECT_APPLY = Reflect.apply;
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_HAS_OWN = Object.hasOwn;
const OBJECT_GET_PROTOTYPE_OF: (value: object) => object = Object.getPrototypeOf;
const HASH_FACTORY = createHash;
const HASH_PROBE = HASH_FACTORY("sha256");
const HASH_PROTOTYPE: object = OBJECT_GET_PROTOTYPE_OF(HASH_PROBE);
type Hash = ReturnType<typeof createHash>;
type HashInput = string | Uint8Array;
const HASH_UPDATE = captureMethod<Hash, [HashInput], Hash>(HASH_PROTOTYPE, "update");
const HASH_DIGEST = captureMethod<Hash, ["hex"], string>(HASH_PROTOTYPE, "digest");

/** Hash loader inputs without consulting mutable Hash prototype methods. */
export function sha256Hex(value: HashInput): string {
  const hash = HASH_FACTORY("sha256");
  REFLECT_APPLY(HASH_UPDATE, hash, [value]);
  return REFLECT_APPLY(HASH_DIGEST, hash, ["hex"]);
}

type CapturedMethod<Receiver, Arguments extends readonly unknown[], Result> = (
  this: Receiver,
  ...arguments_: Arguments
) => Result;

function captureMethod<Receiver, Arguments extends readonly unknown[], Result>(
  prototype: object,
  key: PropertyKey,
): CapturedMethod<Receiver, Arguments, Result> {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(prototype, key);
  if (descriptor === undefined || !OBJECT_HAS_OWN(descriptor, "value"))
    throw new TypeError("required intrinsic method is unavailable");
  const candidate: unknown = descriptor.value;
  if (!isCapturedMethod<Receiver, Arguments, Result>(candidate))
    throw new TypeError("required intrinsic method is unavailable");
  return candidate;
}

function isCapturedMethod<Receiver, Arguments extends readonly unknown[], Result>(
  value: unknown,
): value is CapturedMethod<Receiver, Arguments, Result> {
  return typeof value === "function";
}
