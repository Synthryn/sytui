import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { parseJsonStrict } from "../../src/spec/index.ts";
import { encodeStyleAuthoring } from "./support/style-authoring-packet.ts";

const parsed = parseJsonStrict(
  readFileSync(
    new URL("../../../../spec/sytui/style-authoring-vectors.json", import.meta.url),
    "utf8",
  ),
);
if (!parsed.ok || !Array.isArray(parsed.value)) throw new Error("invalid authoring fixtures");
const vectors = parsed.value.map(
  (value: unknown): { kind: "node" | "theme"; input: unknown; hex: string } => {
    if (
      value === null ||
      typeof value !== "object" ||
      !("kind" in value) ||
      !("input" in value) ||
      !("hex" in value) ||
      (value.kind !== "node" && value.kind !== "theme") ||
      typeof value.hex !== "string"
    )
      throw new Error("invalid authoring fixture");
    return { kind: value.kind, input: value.input, hex: value.hex };
  },
);

function fixture(index: number): (typeof vectors)[number] {
  const value = vectors[index];
  if (value === undefined) throw new Error("missing fixture");
  return value;
}

function recordFixture(index: number): { input: object; hex: string } {
  const vector = fixture(index);
  if (vector.input === null || typeof vector.input !== "object") throw new Error("record fixture");
  return { input: vector.input, hex: vector.hex };
}

function changingClassSource(source: object): object {
  let reads = 0;
  let keyReads = 0;
  return new Proxy(source, {
    ownKeys(target) {
      keyReads += 1;
      return keyReads === 1 ? Reflect.ownKeys(target) : ["state"];
    },
    getOwnPropertyDescriptor(target, key) {
      const descriptor = Object.getOwnPropertyDescriptor(target, key);
      if (key !== "classUtilities" || descriptor === undefined) return descriptor;
      reads += 1;
      return { ...descriptor, value: reads === 1 ? "w-8" : "w-99" };
    },
  });
}

interface OrderingWork {
  entries: number;
  keyUnits: number;
  totalUnits: number;
}

function orderingKey(value: unknown): string {
  if (typeof value === "string") return value;
  if (
    value !== null &&
    typeof value === "object" &&
    "key" in value &&
    typeof value.key === "string"
  )
    return value.key;
  throw new Error("unexpected ordering input");
}

function rejectedOrderingWork(input: unknown): OrderingWork {
  const work: OrderingWork = { entries: 0, keyUnits: 0, totalUnits: 0 };
  const original = Array.prototype.toSorted;
  // Count the actual data copied/compared, while still executing the real sorter.
  const meter = vi.spyOn(Array.prototype, "toSorted").mockImplementation(function (
    this: unknown[],
    compare?: (left: unknown, right: unknown) => number,
  ): unknown[] {
    work.entries = Math.max(work.entries, this.length);
    let total = 0;
    for (const item of this) {
      const key = orderingKey(item);
      work.keyUnits = Math.max(work.keyUnits, key.length);
      total += key.length;
    }
    work.totalUnits = Math.max(work.totalUnits, total);
    const result: unknown[] = original.call(this, compare);
    return result;
  });
  try {
    expect(() => encodeStyleAuthoring("node", { style: input })).toThrow("style_authoring.limit");
  } finally {
    meter.mockRestore();
  }
  return work;
}

const rejectedRecords = [
  {
    name: "too many keys",
    input: Object.fromEntries(Array.from({ length: 8193 }, (_, index) => [`k${index}`, true])),
  },
  {
    name: "oversized common prefixes",
    input: { ["x".repeat(98305) + "a"]: true, ["x".repeat(98305) + "b"]: true },
  },
  {
    name: "aggregate key bytes",
    input: Object.fromEntries(
      Array.from({ length: 5000 }, (_, index) => [`${"x".repeat(64)}${index}`, true]),
    ),
  },
];

describe("raw style authoring packet", () => {
  it.each(vectors)("preserves independently specified $kind bytes", ({ kind, input, hex }) => {
    expect(Buffer.from(encodeStyleAuthoring(kind, input)).toString("hex")).toBe(hex);
  });

  it("snapshots data descriptors once rather than rereading mutable inputs", () => {
    const vector = recordFixture(1);
    const input = changingClassSource(vector.input);
    expect(Buffer.from(encodeStyleAuthoring("node", input)).toString("hex")).toBe(vector.hex);
  });

  it("refuses accessors without evaluating them", () => {
    let invoked = false;
    const input = Object.defineProperty({}, "recipe", {
      enumerable: true,
      get() {
        invoked = true;
        return "secret";
      },
    });
    expect(() => encodeStyleAuthoring("node", input)).toThrow("style_authoring.value");
    expect(invoked).toBe(false);
  });

  it.each([{ recipe: "\ud800" }, { recipe: "\udc00" }, { style: { ["\ud800"]: true } }])(
    "rejects ill-formed UTF16 without replacement",
    (input) => {
      expect(() => encodeStyleAuthoring("node", input)).toThrow("style_authoring.text");
    },
  );

  it("retains valid long Unicode and recipe collections beyond256 entries", () => {
    const source = {
      id: "raw",
      mode: "dark",
      colorDepth: "truecolor",
      tokens: {},
      glyphs: {},
      utilityAliases: { ["界".repeat(43)]: "bold" + "\u3000".repeat(11000) },
      recipes: { many: { variants: Array.from({ length: 257 }, () => ({ when: {}, style: {} })) } },
    };
    const bytes = Buffer.from(encodeStyleAuthoring("theme", source));
    expect(bytes.includes(Buffer.from("界".repeat(43)))).toBe(true);
    expect(bytes.includes(Buffer.from("bold" + "\u3000".repeat(11000)))).toBe(true);
    const variants = bytes.indexOf(Buffer.from("variants"));
    expect(variants).toBeGreaterThan(0);
    expect(bytes.readUInt32LE(variants + 13)).toBe(257);
  });

  it("accepts the UTF8 text boundary and rejects one additional byte", () => {
    const text = "界".repeat(32768);
    const bytes = Buffer.from(encodeStyleAuthoring("node", { recipe: text }));
    expect(bytes.readUInt32LE(61)).toBe(98304);
    expect(bytes.subarray(65).toString()).toBe(text);
    expect(() => encodeStyleAuthoring("node", { recipe: text + "a" })).toThrow(
      "style_authoring.limit",
    );
  });

  it.each([
    { state: {} },
    { environment: undefined },
    { conditions: [true] },
    { utilities: ["bold", null] },
  ])("refuses unknown root channels and incompatible shapes", (input) => {
    expect(() => encodeStyleAuthoring("node", input)).toThrow(
      /style_authoring\.(root_field|value)/u,
    );
  });

  it("bounds preparation work even for omitted members", () => {
    const omitted = Object.fromEntries(
      Array.from({ length: 8192 }, (_, index) => [`v${index}`, undefined]),
    );
    expect(() => encodeStyleAuthoring("node", { style: omitted })).toThrow("style_authoring.limit");
  });

  it("rejects cycles, sparse arrays and nonfinite numeric values", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => encodeStyleAuthoring("node", { style: cyclic })).toThrow("style_authoring.value");
    expect(() => encodeStyleAuthoring("node", { conditions: Array(1) })).toThrow(
      "style_authoring.value",
    );
    expect(() => encodeStyleAuthoring("node", { style: { paint: { opacity: Infinity } } })).toThrow(
      "style_authoring.value",
    );
  });
  it.each(rejectedRecords)("bounds canonical ordering work for $name", ({ input }) => {
    const work = rejectedOrderingWork(input);
    expect(work.entries).toBeLessThanOrEqual(8192);
    expect(work.keyUnits).toBeLessThanOrEqual(98304);
    expect(work.totalUnits).toBeLessThanOrEqual(262144);
  });
});
