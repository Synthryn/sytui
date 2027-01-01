import { afterEach, describe, expect, it, vi } from "vitest";

const TYPED_ARRAY_PROTOTYPE: object = Reflect.getPrototypeOf(Uint8Array.prototype) ?? {};
const ORIGINAL_BYTE_LENGTH = Reflect.getOwnPropertyDescriptor(TYPED_ARRAY_PROTOTYPE, "byteLength");

function byteLengthOf(value: unknown): number {
  const getter: unknown = ORIGINAL_BYTE_LENGTH?.get;
  if (typeof getter !== "function") throw new Error("TypedArray byteLength getter is unavailable");
  const length: unknown = Reflect.apply(getter, value, []);
  if (typeof length !== "number") throw new Error("byteLength is not a number");
  return length;
}

function recordOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null) throw new Error("expected a record");
  return Object.fromEntries(Object.entries(value));
}

/** Loads the snapshot module with a counting TypedArray byteLength getter captured at load time. */
async function loadWithByteLengthProbe() {
  let probes = 0;
  Object.defineProperty(TYPED_ARRAY_PROTOTYPE, "byteLength", {
    ...ORIGINAL_BYTE_LENGTH,
    get(this: unknown): number {
      probes += 1;
      return byteLengthOf(this);
    },
  });
  vi.resetModules();
  const snapshot = await import("../../src/host/native-recovery-snapshot.ts");
  return { snapshot, probes: () => probes };
}

describe("native recovery snapshot byte detection", () => {
  afterEach(() => {
    if (ORIGINAL_BYTE_LENGTH !== undefined) {
      Object.defineProperty(TYPED_ARRAY_PROTOTYPE, "byteLength", ORIGINAL_BYTE_LENGTH);
    }
    vi.resetModules();
  });

  it("never probes the TypedArray getter for ordinary records and arrays", async () => {
    const { snapshot, probes } = await loadWithByteLengthProbe();
    const value = { rows: [{ id: 1, name: "a" }, [2, 3, { deep: true }]], flag: false };

    expect(snapshot.cloneNativeSnapshot(value)).toEqual(value);
    expect(probes()).toBe(0);
  });

  it("replaces entries of a list as a clone of the whole list would", async () => {
    const { snapshot } = await loadWithByteLengthProbe();
    const entry = (node: string, hover: boolean) => snapshot.cloneNativeSnapshot({ node, hover });
    const base = snapshot.cloneNativeSnapshot([entry("1", false), entry("2", false)]);
    const plain = { node: "another", hover: true };
    for (const added of [entry("longer than before", true), plain]) {
      const list = snapshot.replaceInNativeSnapshot(base, new Map([[1, added]]));
      const { value, graphBytes } = snapshot.cloneNativeSnapshotWithSize([base[0], added]);

      expect(list).toEqual(value);
      expect([list, ...list].filter((held) => !Object.isFrozen(held))).toEqual([]);
      expect(snapshot.cloneNativeSnapshotWithSize(list)).toEqual({ value: list, graphBytes });
    }
    expect(base[1]).toEqual({ node: "2", hover: false });
  });

  it("still clones real byte arrays defensively through the getter", async () => {
    const { snapshot, probes } = await loadWithByteLengthProbe();
    const bytes = new Uint8Array([1, 2, 3]);

    const clone = recordOf(snapshot.cloneNativeSnapshot({ bytes }))["bytes"];

    expect(clone).toEqual(bytes);
    expect(clone).not.toBe(bytes);
    expect(probes()).toBeGreaterThan(0);
  });

  it("rejects non-byte lookalikes without admitting them as bytes", async () => {
    const { snapshot } = await loadWithByteLengthProbe();
    const lookalike: object = {};
    Reflect.setPrototypeOf(lookalike, Uint8Array.prototype);

    expect(() => snapshot.cloneNativeSnapshot({ lookalike })).toThrow(TypeError);
  });
});
