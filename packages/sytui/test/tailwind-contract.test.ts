import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  decodeProgramRecord,
  encodeProgramRecord,
  validateProgramRecord,
  RECORD_LIMITS,
  type Condition,
} from "../src/tailwind/contract.js";

const directory = new URL("./fixtures/tailwind-records/", import.meta.url);
interface Fixture {
  candidate: string;
  programs: { record: unknown; wireHex: string }[];
}
const fixtures = readdirSync(directory)
  .filter((name) => name.endsWith(".json"))
  .toSorted()
  .map((name): Fixture => {
    const parsed: unknown = JSON.parse(readFileSync(new URL(name, directory), "utf8"));
    return Object.assign({ candidate: "", programs: [] }, parsed);
  });
const first = fixtures[0]?.programs[0];
if (first === undefined) throw new Error("Missing official fixtures");
const base = validateProgramRecord(first.record);

describe("official Tailwind record boundary", () => {
  for (const fixture of fixtures) {
    it(`round-trips official ${fixture.candidate} without resolving CSS`, () => {
      expect(fixture.programs.length).toBeGreaterThan(0);
      for (const { record, wireHex } of fixture.programs) {
        const bytes = encodeProgramRecord(record);
        expect(Buffer.from(bytes).toString("hex")).toBe(wireHex);
        expect(decodeProgramRecord(bytes)).toEqual(record);
        expect(validateProgramRecord(record).candidate).toBe(fixture.candidate);
      }
    });
  }
  it("preserves nested boolean conditions and named relationships", () => {
    const conditions: Condition = {
      kind: "or",
      children: [
        { kind: "not", inner: { kind: "state", name: "disabled" } },
        {
          kind: "relation",
          relation: "peer",
          name: "choice",
          inner: { kind: "attr", namespace: "data", name: "state", op: "includes", value: "open" },
        },
        { kind: "container", name: "panel", minColumns: 40, maxColumns: 80 },
      ],
    };
    expect(decodeProgramRecord(encodeProgramRecord({ ...base, conditions })).conditions).toEqual(
      conditions,
    );
  });
  it("preserves inline origin and refuses unknown origins", () => {
    const record = { ...base, origin: "inline" };
    expect(decodeProgramRecord(encodeProgramRecord(record))).toEqual(record);
    expect(() => encodeProgramRecord({ ...base, origin: "other" })).toThrow(
      "tailwind_record.value",
    );
  });
  it("does not confuse class-name prefixes or lose importance", () => {
    const grid = fixtures.find((f) => f.candidate === "grid");
    expect(
      grid?.programs.map((p) =>
        validateProgramRecord(p.record).declarations.map((d) => d.property),
      ),
    ).toEqual([["display"]]);
    const padding = fixtures.find((f) => f.candidate === "p-4");
    expect(
      padding?.programs.flatMap((p) =>
        validateProgramRecord(p.record).declarations.map((d) => d.important),
      ),
    ).toEqual([false]);
    expect(
      fixtures
        .find((f) => f.candidate === "p-4!")
        ?.programs.flatMap((p) =>
          validateProgramRecord(p.record).declarations.map((d) => d.important),
        ),
    ).toEqual([true]);
  });
  it("rejects all declared resource limits with a stable code", () => {
    const excess = (n: number): unknown[] =>
      Array.from({ length: n + 1 }, () => base.declarations[0]);
    const invalid = [
      { ...base, candidate: "x".repeat(RECORD_LIMITS.textBytes + 1) },
      { ...base, declarations: excess(RECORD_LIMITS.declarations) },
      { ...base, customPropertyDefaults: excess(RECORD_LIMITS.defaults) },
      {
        ...base,
        conditions: {
          kind: "and",
          children: Array.from({ length: 33 }, () => ({ kind: "and", children: [] })),
        },
      },
      {
        ...base,
        conditions: Array.from({ length: 16 }).reduce<Condition>(
          (inner) => ({ kind: "not", inner }),
          { kind: "and", children: [] },
        ),
      },
      {
        ...base,
        conditions: {
          kind: "and",
          children: Array.from({ length: 32 }, () => ({
            kind: "and",
            children: Array.from({ length: 4 }, () => ({ kind: "and", children: [] })),
          })),
        },
      },
      {
        ...base,
        declarations: Array.from({ length: 256 }, () => ({
          ...base.declarations[0],
          value: "x".repeat(8192),
        })),
      },
    ];
    for (const value of invalid)
      expect(() => encodeProgramRecord(value)).toThrow("tailwind_record.limit");
    expect(() => decodeProgramRecord(new Uint8Array(RECORD_LIMITS.packetBytes + 1))).toThrow(
      "tailwind_record.limit",
    );
  });
  it("rejects malformed, incompatible and incomplete packets", () => {
    const bytes = encodeProgramRecord(base);
    for (let end = 0; end < bytes.length; end++)
      expect(() => decodeProgramRecord(bytes.subarray(0, end))).toThrow(
        "tailwind_record.truncated",
      );
    expect(() => decodeProgramRecord(Uint8Array.from([...bytes, 0]))).toThrow(
      "tailwind_record.trailing",
    );
    const bad = bytes.slice();
    bad[6] = 2;
    expect(() => decodeProgramRecord(bad)).toThrow("tailwind_record.revision");
    for (const value of [
      { ...base, programId: 0 },
      { ...base, candidate: "\ud800" },
      { ...base, extra: true },
      { ...base, conditions: { kind: "state", name: "unknown" } },
    ])
      expect(() => encodeProgramRecord(value)).toThrow("tailwind_record.value");
  });

  it("checks a record once: its own result passes, a copy of it is checked again", () => {
    expect(validateProgramRecord(base)).toBe(base);
    expect(() => encodeProgramRecord({ ...base, programId: 0 })).toThrow("tailwind_record.value");
  });
});
