import { describe, expect, it } from "vitest";

import { snapshotAdmissionOptions } from "../src/admission-options.ts";

const OBJECT_DEFINE_PROPERTY = Object.defineProperty;
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;

type TrapCounts = {
  ownKeys: number;
  descriptors: number;
  has: number;
};

function requireDefined<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("test value is missing");
  return value;
}

function replaceIntrinsic(target: object, key: PropertyKey): () => void {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(target, key);
  if (descriptor === undefined) throw new Error(`intrinsic ${String(key)} is unavailable`);
  OBJECT_DEFINE_PROPERTY(target, key, {
    ...descriptor,
    value: (): never => {
      throw new Error(`tampered intrinsic ${String(key)} was called`);
    },
  });
  return (): void => {
    OBJECT_DEFINE_PROPERTY(target, key, descriptor);
  };
}

function proxyWithCounts(
  target: object,
  keys: readonly string[],
  counts: TrapCounts,
  descriptor: (key: PropertyKey) => PropertyDescriptor | undefined = (key) =>
    OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(target, key),
): object {
  return new Proxy(target, {
    ownKeys: (): string[] => {
      counts.ownKeys += 1;
      return [...keys];
    },
    getOwnPropertyDescriptor: (_target, key): PropertyDescriptor | undefined => {
      counts.descriptors += 1;
      return descriptor(key);
    },
    has: (): boolean => {
      counts.has += 1;
      return true;
    },
  });
}

describe("admission option snapshots", () => {
  it("takes one key and descriptor snapshot without consulting hasOwn", () => {
    const counts: TrapCounts = { ownKeys: 0, descriptors: 0, has: 0 };
    const target = { nowEpochMs: 42, clock: { now: (): number => 7 } };
    const snapshot = snapshotAdmissionOptions(
      proxyWithCounts(target, ["nowEpochMs", "clock"], counts),
    );

    expect(snapshot).not.toBeNull();
    expect(snapshot?.nowEpochMs).toBe(42);
    expect(counts).toEqual({ ownKeys: 1, descriptors: 2, has: 0 });
  });

  it("rejects a key/descriptor mismatch after one descriptor trap", () => {
    const counts: TrapCounts = { ownKeys: 0, descriptors: 0, has: 0 };
    const target = { nowEpochMs: 42 };
    const proxy = proxyWithCounts(target, ["nowEpochMs"], counts, () => undefined);

    expect(snapshotAdmissionOptions(proxy)).toBeNull();
    expect(counts).toEqual({ ownKeys: 1, descriptors: 1, has: 0 });
  });

  it("rejects an accessor without replaying its descriptor trap", () => {
    const counts: TrapCounts = { ownKeys: 0, descriptors: 0, has: 0 };
    const target = {};
    const proxy = proxyWithCounts(
      target,
      ["nowEpochMs"],
      counts,
      (): PropertyDescriptor => ({
        configurable: true,
        enumerable: true,
        get: (): number => 42,
      }),
    );

    expect(snapshotAdmissionOptions(proxy)).toBeNull();
    expect(counts).toEqual({ ownKeys: 1, descriptors: 1, has: 0 });
  });

  it("does not replay a changing ownKeys result", () => {
    const counts: TrapCounts = { ownKeys: 0, descriptors: 0, has: 0 };
    const target = { nowEpochMs: 42 };
    const ownKeySnapshots: readonly string[][] = [["nowEpochMs"]];
    const proxy = new Proxy(target, {
      ownKeys: (): string[] => {
        counts.ownKeys += 1;
        return requireDefined(ownKeySnapshots[counts.ownKeys - 1]);
      },
      getOwnPropertyDescriptor: (_target, key): PropertyDescriptor | undefined => {
        counts.descriptors += 1;
        return OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(target, key);
      },
      has: (): boolean => {
        counts.has += 1;
        return true;
      },
    });

    expect(snapshotAdmissionOptions(proxy)?.nowEpochMs).toBe(42);
    expect(counts).toEqual({ ownKeys: 1, descriptors: 1, has: 0 });
  });

  it("rejects excessive keys before reading a descriptor", () => {
    const counts: TrapCounts = { ownKeys: 0, descriptors: 0, has: 0 };
    const target = { nowEpochMs: 42, clock: { now: (): number => 7 } };
    const proxy = proxyWithCounts(target, ["nowEpochMs", "clock", "unexpected"], counts);

    expect(snapshotAdmissionOptions(proxy)).toBeNull();
    expect(counts).toEqual({ ownKeys: 1, descriptors: 0, has: 0 });
  });

  it("rejects an unknown key before reading preceding allowed descriptors", () => {
    const counts: TrapCounts = { ownKeys: 0, descriptors: 0, has: 0 };
    const target = { nowEpochMs: 42 };
    const proxy = proxyWithCounts(target, ["nowEpochMs", "unexpected"], counts);

    expect(snapshotAdmissionOptions(proxy)).toBeNull();
    expect(counts).toEqual({ ownKeys: 1, descriptors: 0, has: 0 });
  });

  it("uses captured primordials instead of mutable iterator and intrinsic methods", () => {
    const keys: readonly [object, PropertyKey][] = [
      [Reflect, "ownKeys"],
      [Reflect, "apply"],
      [Object, "defineProperty"],
      [Object, "getOwnPropertyDescriptor"],
      [Object, "hasOwn"],
      [Object, "setPrototypeOf"],
      [Array, "isArray"],
      [Array.prototype, "push"],
      [Array.prototype, Symbol.iterator],
      [Number, "isFinite"],
    ];
    const restores: Array<() => void> = [];
    for (let index = 0; index < keys.length; index += 1) {
      const entry = requireDefined(keys[index]);
      restores[index] = replaceIntrinsic(entry[0], entry[1]);
    }

    let snapshot: ReturnType<typeof snapshotAdmissionOptions>;
    try {
      snapshot = snapshotAdmissionOptions({ nowEpochMs: 42 });
    } finally {
      for (let index = restores.length - 1; index >= 0; index -= 1) {
        requireDefined(restores[index])();
      }
    }

    expect(snapshot?.nowEpochMs).toBe(42);
  });
});
