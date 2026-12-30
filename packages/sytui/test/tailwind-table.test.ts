import { describe, expect, it } from "vitest";

import { createTailwindCompiler } from "../src/tailwind/compiler.js";
import { decodeProgramRecord, encodeProgramRecord } from "../src/tailwind/contract.js";
import { withComponentTheme } from "../src/tailwind/default-compiler.ts";
import { sytuiRelease } from "../src/tailwind/prepared-table.ts";
import { compileTailwindSnapshot } from "../src/tailwind/snapshot-compile.ts";

const CLASSES = "flex p-4 bg-primary hover:bg-accent not-a-class";
const snapshot = await compileTailwindSnapshot({}, [CLASSES]);
const { table: _, ...derived } = snapshot;

async function styled(from: typeof snapshot) {
  const compiler = await createTailwindCompiler(withComponentTheme({ snapshot: from }));
  const { records, unknown } = compiler.compileClasses(CLASSES);
  const stripped = records.map((record) => ({ ...record, programId: 0 }));
  return { compiler, records, stripped, unknown };
}

describe("prepared class table", () => {
  it("answers as deriving from the sheet does, with packets under this run's ids", async () => {
    const prepared = await styled(snapshot);
    const fromSheet = await styled(derived);
    expect(prepared.stripped).toEqual(fromSheet.stripped);
    expect(prepared.unknown).toEqual(["not-a-class"]);
    expect(
      prepared.records.map((record) => decodeProgramRecord(encodeProgramRecord(record))),
    ).toEqual(prepared.records);
    expect(new Set(prepared.records.map((record) => record.programId)).size).toBe(
      prepared.records.length,
    );
  });

  it("is ignored when another release prepared it", async () => {
    const stale = { ...snapshot, table: { sytui: "0.0.0", classes: { flex: ["AAAA"] } } };
    const fromStale = await styled(stale);
    expect(fromStale.stripped).toEqual((await styled(derived)).stripped);
  });

  it("derives a class whose packet has another revision", async () => {
    const broken = {
      ...snapshot,
      table: { sytui: sytuiRelease(), classes: { flex: ["AAAAAAAAAAAAAAAA"] } },
    };
    expect((await styled(broken)).stripped).toEqual((await styled(derived)).stripped);
  });
});
