import { describe, expect, it } from "vitest";

import { boundedJsonFrame, encodedByteLength } from "../src/bounded-json.ts";
import { processResourceProfileViolation } from "../src/process-runner.ts";

const OBJECT_DEFINE_PROPERTY = Object.defineProperty;
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;

const BOUNDED_VALUE = {
  é: ["line\n", -0, { control: "\u0001", wide: "漢" }],
};
const BOUNDED_FRAME = '{"é":["line\\n",0,{"control":"\\u0001","wide":"漢"}]}';

function replaceIntrinsic(target: object, property: PropertyKey): () => void {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(target, property);
  if (descriptor === undefined) {
    throw new Error(`intrinsic ${String(property)} is not replaceable`);
  }
  OBJECT_DEFINE_PROPERTY(target, property, {
    ...descriptor,
    value: (): never => {
      throw new Error(`tampered intrinsic ${String(property)} was called`);
    },
  });
  return (): void => {
    OBJECT_DEFINE_PROPERTY(target, property, descriptor);
  };
}

function replaceFreezeWithNull(): () => void {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(Object, "freeze");
  if (descriptor === undefined || typeof descriptor.value !== "function") {
    throw new Error("Object.freeze is not replaceable");
  }
  OBJECT_DEFINE_PROPERTY(Object, "freeze", {
    ...descriptor,
    value: (): null => null,
  });
  return (): void => {
    OBJECT_DEFINE_PROPERTY(Object, "freeze", descriptor);
  };
}

describe("bounded Component JSON frames", () => {
  it("uses captured primordials while encoding an exact UTF-8 byte bound", () => {
    const limit = encodedByteLength(BOUNDED_FRAME);
    expect(boundedJsonFrame(BOUNDED_VALUE, limit)).toBe(BOUNDED_FRAME);
    expect(boundedJsonFrame(BOUNDED_VALUE, limit - 1)).toBeNull();

    const intrinsics: readonly [object, PropertyKey][] = [
      [Reflect, "apply"],
      [TextEncoder.prototype, "encode"],
      [Array, "isArray"],
      [Array.prototype, "push"],
      [Array.prototype, "join"],
      [Object, "keys"],
      [Object, "getOwnPropertyDescriptor"],
      [Object, "hasOwn"],
      [Object, "is"],
      [Number, "isFinite"],
      [Number, "isSafeInteger"],
      [Number.prototype, "toString"],
      [String.prototype, "charAt"],
      [String.prototype, "charCodeAt"],
      [String.prototype, "padStart"],
      [Set.prototype, "has"],
      [Set.prototype, "add"],
      [Set.prototype, "delete"],
      [globalThis, "Reflect"],
      [globalThis, "Object"],
      [globalThis, "Array"],
      [globalThis, "Number"],
      [globalThis, "String"],
      [globalThis, "Set"],
    ];
    for (const [target, property] of intrinsics) {
      const restore = replaceIntrinsic(target, property);
      let result: string | null;
      try {
        result = boundedJsonFrame(BOUNDED_VALUE, limit);
      } finally {
        restore();
      }
      expect(result).toBe(BOUNDED_FRAME);
    }
  });

  it("does not let an overridden Object.freeze erase resource violations", () => {
    const restore = replaceFreezeWithNull();
    let violation: ReturnType<typeof processResourceProfileViolation>;
    try {
      violation = processResourceProfileViolation({ memoryBytes: 1, stackBytes: 1 });
    } finally {
      restore();
    }
    expect(violation).toEqual({ field: "memoryBytes", minimumBytes: 64 * 1_048_576 });
  });
});
