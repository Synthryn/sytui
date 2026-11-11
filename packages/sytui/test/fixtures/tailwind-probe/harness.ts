import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { vi, type MockInstance } from "vitest";
import type { NativeFrameSnapshot } from "../../../src/host/index.ts";
import * as nativeFacadeModule from "../../../src/native-facade.ts";
import { createTailwindCompiler, type TailwindCompiler } from "../../../src/tailwind/compiler.ts";
import { render, type RenderResult } from "../../../src/testing.ts";
import { TestOutputStream } from "../../../src/testing-streams.ts";
import { inventory } from "./inventory.ts";
import { motionVerifiers } from "./motion.ts";
import { recipe, type Channel, type Recipe, type Row } from "./recipes.ts";

interface Evidence {
  readonly text: string;
  readonly geometry: readonly (readonly [string, number, number, number])[];
  readonly partition: string;
  readonly columns: number;
  readonly sgr: readonly string[];
}
interface Counts {
  total: number;
  excluded: number;
  eligible: number;
  pass: number;
  fail: number;
}
export interface Measurement {
  readonly totals: Readonly<Record<string, number>>;
  readonly families: Readonly<Record<string, Counts>>;
  readonly passing: readonly string[];
  readonly failing: readonly { readonly className: string; readonly failure: string }[];
  readonly reportPath: string;
}

const root = new URL("../../../../../", import.meta.url);
export const reportPath = fileURLToPath(new URL(".cache/tailwind-probe-matrix.json", root));
// Unique per run: the matrix and gate tests may measure in parallel.
const logPath = fileURLToPath(new URL(`.cache/tailwind-probe-${randomUUID()}.jsonl`, root));
const C8_FAMILIES: Readonly<Record<string, true>> = {
  Transforms: true,
  Transitions: true,
  Animations: true,
};
// D-29 scopes by feature, not by inventory category: these rows exercise transforms,
// transitions or animations through another family's variant or property. Rows with a
// `motionVerifiers` entry execute on the native motion clock and leave the deferred set.
const C8_ROWS: Readonly<Record<string, true>> = {
  "translate-x-2": true,
  "-translate-x-2": true,
  "active:scale-95": true,
};
const isC8 = (row: { readonly category: string; readonly className: string }): boolean =>
  (row.category in C8_FAMILIES || row.className in C8_ROWS) && !(row.className in motionVerifiers);
const SGR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");
let outputBytes = "";

type Spy = MockInstance<typeof nativeFacadeModule.createNativeFacadeBridge>;

function evidence(mounted: RenderResult, spy: Spy): Evidence {
  const text = mounted.frame();
  // Observe the real bridge's admitted frame, not the selection-only projection.
  const result = spy.mock.results.at(-1);
  const frame: NativeFrameSnapshot | null | undefined =
    result?.type === "return"
      ? result.value.session?.lastAppliedCommit?.()?.nativeFrame
      : undefined;
  if (frame === undefined || frame === null) throw new Error("native cell frame was not published");
  // Style ids are per-frame interned: compare their partition of every cell, not the raw ids.
  const order = new Map<string, number>();
  const partition = frame.cells
    .map((cell) => {
      const known = order.get(cell.styleId) ?? order.size;
      order.set(cell.styleId, known);
      return known.toString(36);
    })
    .join("");
  const sgr = [...new Set(outputBytes.match(SGR) ?? [])];
  outputBytes = "";
  return {
    text,
    geometry: frame.spans.map((span) => [span.text, span.column, span.row, span.width]),
    partition,
    columns: frame.columns,
    sgr,
  };
}

const shape = (value: Evidence): string =>
  JSON.stringify([value.columns, value.partition, value.geometry]);

/** Whether `next` writes an SGR code the earlier output never wrote (a visible paint change). */
const introduces = (next: Evidence, earlier: Evidence): boolean =>
  next.sgr.some((code) => !earlier.sgr.includes(code));

function differs(left: Evidence, right: Evidence, channel: Channel): boolean {
  return (
    shape(left) !== shape(right) ||
    (channel === "paint" && (introduces(left, right) || introduces(right, left)))
  );
}

function summary(value: Evidence | undefined): object | null {
  if (value === undefined) return null;
  return {
    text: value.text,
    geometry: value.geometry,
    styleGroups: new Set(value.partition).size,
    partitionRows: value.partition.match(new RegExp(`.{1,${String(value.columns)}}`, "gu")),
    sgr: value.sgr,
  };
}

/** A fresh session showing `classes` with the recipe's condition switched `on` or off. */
async function observe(
  spec: Recipe,
  classes: string,
  on: boolean,
  spy: Spy,
  diagnostics: string[] | null,
): Promise<Evidence> {
  const state = on ? "on" : "off";
  const [columns, rows] = spec.variant?.size?.[state] ?? [80, 24];
  const environment = spec.variant?.env?.[state];
  const logStart = readFileSync(logPath, "utf8").length;
  spy.mockClear();
  outputBytes = "";
  const mounted = await render(spec.scene(classes, on), {
    columns,
    rows,
    ...(environment === undefined ? {} : { styleEnvironment: environment }),
  });
  try {
    await spec.variant?.act?.(mounted, on);
    return evidence(mounted, spy);
  } finally {
    await mounted.unmount();
    if (diagnostics !== null) diagnostics.push(...unsupportedSince(logStart));
  }
}

function unsupportedSince(offset: number): string[] {
  return readFileSync(logPath, "utf8")
    .slice(offset)
    .split("\n")
    .filter((line) => line.includes('"event":"sytui.style.unsupported"'));
}

/** One session that flips the condition live and back (not possible for environment). */
async function toggle(
  spec: Recipe,
  classes: string,
  spy: Spy,
): Promise<{ off: Evidence; on: Evidence; restored: Evidence } | null> {
  const { variant } = spec;
  if (variant === null || variant.env !== undefined) return null;
  const sizeOff = variant.size?.off ?? [80, 24];
  spy.mockClear();
  outputBytes = "";
  const mounted = await render(spec.scene(classes, false), {
    columns: sizeOff[0],
    rows: sizeOff[1],
  });
  try {
    await variant.act?.(mounted, false);
    const off = evidence(mounted, spy);
    const flip = async (on: boolean): Promise<Evidence> => {
      if (variant.size === undefined) {
        await mounted.rerender(spec.scene(classes, on));
        await variant.act?.(mounted, on);
      } else {
        const [columns, rows] = on ? variant.size.on : variant.size.off;
        await mounted.user.resize(columns, rows);
      }
      return evidence(mounted, spy);
    };
    const on = await flip(true);
    const restored = await flip(false);
    return { off, on, restored };
  } finally {
    await mounted.unmount();
  }
}

interface Outcome {
  readonly control?: Evidence;
  readonly inactive?: Evidence;
  readonly active?: Evidence;
  readonly restored?: Evidence;
}

async function verify(
  row: Row,
  spec: Recipe,
  spy: Spy,
  diagnostics: string[],
  seen: { -readonly [Key in keyof Outcome]: Outcome[Key] },
): Promise<void> {
  const motion = motionVerifiers[row.className];
  if (motion !== undefined) {
    await motion(() => {
      const bytes = outputBytes;
      outputBytes = "";
      return bytes;
    });
    return;
  }
  if (isC8(row)) {
    throw new Error("C8-deferred motion/transform execution; not browser-only");
  }
  if (spec.variant === null) {
    seen.control = await observe(spec, spec.control, false, spy, null);
    seen.inactive = await observe(spec, row.className, false, spy, diagnostics);
    assert.ok(
      differs(seen.inactive, seen.control, spec.channel),
      `${spec.channel} contrasts with control`,
    );
    return;
  }
  const { variant } = spec;
  if (variant.activeOnly === true) {
    seen.control = await observe(spec, spec.control, true, spy, null);
    seen.active = await observe(spec, row.className, true, spy, diagnostics);
    assert.ok(
      differs(seen.active, seen.control, spec.channel),
      "active variant differs from control",
    );
    return;
  }
  const controlOff = await observe(spec, spec.control, false, spy, null);
  seen.control = await observe(spec, spec.control, true, spy, null);
  seen.inactive = await observe(spec, row.className, false, spy, diagnostics);
  seen.active = await observe(spec, row.className, true, spy, diagnostics);
  assert.equal(shape(seen.inactive), shape(controlOff), "inactive variant equals the control");
  assert.ok(
    differs(seen.active, seen.control, spec.channel),
    "active variant differs from control",
  );
  const live = await toggle(spec, row.className, spy);
  if (live === null) return;
  seen.restored = live.restored;
  assert.ok(differs(live.on, live.off, spec.channel), "live activation changes evidence");
  assert.equal(shape(live.restored), shape(live.off), "variant restores the inactive frame");
}

async function probeRow(
  row: Row,
  compiler: TailwindCompiler,
  spy: Spy,
): Promise<{ failure: string | null; entry: object }> {
  const compiled = compiler.compileClasses(row.className);
  const records = compiled.records.filter((record) => record.candidate === row.className);
  const spec = recipe(row);
  const diagnostics: string[] = [];
  const seen: { -readonly [Key in keyof Outcome]: Outcome[Key] } = {};
  let failure: string | null = null;
  try {
    assert.deepEqual(compiled.unknown, [], "official recognition");
    assert.deepEqual(compiled.unsupported, [], "condition/declaration record lowering");
    assert.ok(records.length > 0, "official program records");
    await verify(row, spec, spy, diagnostics, seen);
  } catch (cause: unknown) {
    failure =
      cause instanceof Error
        ? `${cause.message}${cause.cause instanceof Error ? `: ${cause.cause.message}` : ""}`
        : String(cause);
  }
  if (diagnostics.length > 0) {
    failure = `native admission/lowering diagnostic: ${[...new Set(diagnostics)].join("\n")}`;
  }
  return {
    failure,
    entry: {
      ...row,
      scope: isC8(row) ? "C8" : "C3",
      result: failure === null ? "pass" : "fail",
      failure,
      official: { unknown: compiled.unknown, unsupported: compiled.unsupported, records },
      diagnostics,
      evidence: {
        channel: spec.channel,
        control: control(seen),
        inactive: summary(seen.inactive),
        active: summary(seen.active),
        restored: summary(seen.restored),
      },
    },
  };
}

const control = (seen: Outcome): object | null => summary(seen.control);

const baselinePath = fileURLToPath(new URL("./baseline.json", import.meta.url));

/** Rows that passed when the baseline was last recorded (`SYTUI_PROBE_UPDATE_BASELINE=1`). */
export function readBaseline(): readonly string[] {
  const parsed: unknown = JSON.parse(readFileSync(baselinePath, "utf8"));
  assert.ok(Array.isArray(parsed) && parsed.every((name) => typeof name === "string"));
  return parsed.map(String);
}

export async function measure(): Promise<Measurement> {
  assert.equal(inventory.length, 187);
  assert.equal(new Set(inventory.map((row) => row.className)).size, 187);
  mkdirSync(new URL(".cache/", root), { recursive: true });
  writeFileSync(logPath, "");
  vi.stubEnv("SYTUI_LOG", `trace,file=${logPath}`);
  const spy = vi.spyOn(nativeFacadeModule, "createNativeFacadeBridge");
  const outputSpy = vi
    .spyOn(TestOutputStream.prototype, "write")
    .mockImplementation((...arguments_: unknown[]): boolean => {
      const bytes = arguments_[0];
      if (typeof bytes === "string") outputBytes += bytes;
      else if (bytes instanceof Uint8Array) outputBytes += new TextDecoder().decode(bytes);
      return true;
    });
  const compiler = await createTailwindCompiler();
  const results: object[] = [];
  const families = new Map<string, Counts>();
  const passing: string[] = [];
  const failing: { className: string; failure: string }[] = [];
  let excluded = 0;
  let c3Eligible = 0;
  let c3Pass = 0;
  try {
    for (const row of inventory) {
      const family = families.get(row.category) ?? {
        total: 0,
        excluded: 0,
        eligible: 0,
        pass: 0,
        fail: 0,
      };
      families.set(row.category, family);
      family.total += 1;
      if (row.exclusion !== null) {
        excluded += 1;
        family.excluded += 1;
        results.push({ ...row, result: "excluded", evidence: row.exclusion });
        continue;
      }
      family.eligible += 1;
      const c3 = !isC8(row);
      if (c3) c3Eligible += 1;
      const { failure, entry } = await probeRow(row, compiler, spy);
      results.push(entry);
      if (failure === null) {
        family.pass += 1;
        passing.push(row.className);
        if (c3) c3Pass += 1;
      } else {
        family.fail += 1;
        failing.push({ className: row.className, failure });
      }
      spy.mockClear();
    }
  } finally {
    spy.mockRestore();
    outputSpy.mockRestore();
    vi.unstubAllEnvs();
    rmSync(logPath, { force: true });
  }
  const eligible = inventory.length - excluded;
  const totals = {
    total: inventory.length,
    excluded,
    eligible,
    pass: passing.length,
    fail: eligible - passing.length,
    fullRatio: passing.length / eligible,
    c3Eligible,
    c3Pass,
    c3Fail: c3Eligible - c3Pass,
    c3Ratio: c3Pass / c3Eligible,
  };
  const familyTotals = Object.fromEntries(families);
  writeFileSync(
    reportPath,
    `${JSON.stringify({ totals, families: familyTotals, officialCSS: compiler.css, results }, null, 2)}\n`,
  );
  if (process.env.SYTUI_PROBE_UPDATE_BASELINE === "1") {
    writeFileSync(baselinePath, `${JSON.stringify(passing, null, 2)}\n`);
  }
  return { totals, families: familyTotals, passing, failing, reportPath };
}
