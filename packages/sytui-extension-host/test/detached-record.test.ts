import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue } from "@sytui/spec";

import {
  detachJsonValue,
  type DetachedJsonResult,
  immutableArray,
  immutableRecord,
  readDataProperty,
  MISSING_DATA_PROPERTY,
} from "../src/detached-record.ts";

function requireDetachedObject(result: DetachedJsonResult): JsonObject {
  if (!result.ok) throw new Error("expected a detached object");
  return requireJsonObject(result.value);
}

function requireJsonObject(value: JsonValue): JsonObject {
  if (!isJsonObject(value)) {
    throw new Error("expected a JSON object");
  }
  return value;
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

describe("detached Component boundary records", () => {
  it("copies only closed data into non-extensible records", () => {
    const source = {
      nested: { value: 7 },
      rows: [{ label: "ready" }],
    };

    const result = requireDetachedObject(detachJsonValue(source));

    expect(Object.getPrototypeOf(result)).toBeNull();
    expect(Object.isExtensible(result)).toBe(false);
    expect(Object.getOwnPropertyDescriptor(result, "nested")).toMatchObject({
      configurable: false,
      enumerable: true,
      writable: false,
    });
    const nested = requireJsonObject(result["nested"]);
    expect(typeof nested).toBe("object");
    expect(Object.getPrototypeOf(nested)).toBeNull();
    expect(Object.isExtensible(nested)).toBe(false);
    expect(nested["value"]).toBe(7);
  });

  it("rejects accessors, cycles, symbols, and inherited records without invoking getters", () => {
    let getterCalls = 0;
    const accessor: Record<string, unknown> = {};
    Object.defineProperty(accessor, "value", {
      configurable: true,
      enumerable: true,
      get: (): number => {
        getterCalls += 1;
        return 1;
      },
    });
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    const symbolKey = { [Symbol("boundary")]: true };
    const inherited = {};
    Object.setPrototypeOf(inherited, { value: 1 });

    expect(detachJsonValue(accessor).ok).toBe(false);
    expect(detachJsonValue(cyclic).ok).toBe(false);
    expect(detachJsonValue(symbolKey).ok).toBe(false);
    expect(detachJsonValue(inherited).ok).toBe(false);
    expect(getterCalls).toBe(0);
  });

  it("rejects sparse and malformed arrays", () => {
    const sparse: string[] = [];
    sparse.length = 1;
    const extra: string[] = ["ready"];
    Object.defineProperty(extra, "metadata", {
      configurable: true,
      enumerable: false,
      value: true,
    });
    const accessor: string[] = ["ready"];
    Object.defineProperty(accessor, "0", {
      configurable: true,
      enumerable: true,
      get: (): string => "unexpected",
    });

    expect(detachJsonValue(sparse).ok).toBe(false);
    expect(detachJsonValue(extra).ok).toBe(false);
    expect(detachJsonValue(accessor).ok).toBe(false);
  });

  it("builds records and arrays that cannot be extended or rewritten", () => {
    const record = immutableRecord<{ readonly value: number }>([["value", 1]]);
    const array = immutableArray(["ready"]);

    expect(Object.getPrototypeOf(record)).toBeNull();
    expect(Object.isExtensible(record)).toBe(false);
    expect(Object.isExtensible(array)).toBe(false);
    expect(Reflect.set(record, "value", 2)).toBe(false);
    expect(Reflect.set(array, 0, "changed")).toBe(false);
    expect(record["value"]).toBe(1);
    expect(array[0]).toBe("ready");
  });

  it("reads only own data properties", () => {
    const value = { ready: true };
    const accessor: Record<string, unknown> = {};
    Object.defineProperty(accessor, "ready", {
      enumerable: true,
      get: (): boolean => true,
    });

    expect(readDataProperty(value, "ready")).toBe(true);
    expect(readDataProperty(value, "missing")).toBe(MISSING_DATA_PROPERTY);
    expect(readDataProperty(accessor, "ready")).toBe(MISSING_DATA_PROPERTY);
  });
});
