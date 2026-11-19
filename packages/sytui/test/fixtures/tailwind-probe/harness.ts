import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import type { NativeFrameSnapshot } from "../../../src/host/index.ts";
import * as nativeFacadeModule from "../../../src/native-facade.ts";
import { createTailwindCompiler, type TailwindCompiler } from "../../../src/tailwind/compiler.ts";
import { createUser } from "../../../src/testing-user.ts";
import { render, type RenderResult } from "../../../src/testing.ts";
import { TestOutputStream } from "../../../src/testing-streams.ts";
import { inventory } from "./inventory.ts";
import { openKittyTerminal } from "./kitty-terminal.mjs";
import { kittyMotionVerifiers } from "./kitty-motion.ts";
import { motionVerifiers } from "./motion.ts";
import { recipe, type Actor, type Channel, type Recipe, type Row } from "./recipes.ts";

/** Where the frame goes: terminal cells, or cells plus Kitty graphics on a real pseudo-terminal. */
export type RouteName = "cell" | "kitty";
/**
 * What the probe found for a row. `partial`: the effect shows, but the inactive state differs
 * from the control or a live switch does not come back. `rejected`: the compiler or the engine
 * refuses the class. `deferred`: the route does not execute the row yet.
 */
export type Verdict = "works" | "partial" | "no effect" | "rejected" | "deferred";

/** A probe finding other than `works`, with the verdict the baseline records for the row. */
class Finding extends Error {
  readonly verdict: Exclude<Verdict, "works">;
  constructor(verdict: Exclude<Verdict, "works">, message: string) {
    super(message);
    this.verdict = verdict;
  }
}

function hold(condition: boolean, verdict: Exclude<Verdict, "works">, message: string): void {
  if (!condition) throw new Finding(verdict, message);
}

interface Evidence {
  /** Everything two observations are compared by. */
  readonly shape: string;
  /** SGR codes written while the scene was shown; only the cell route compares paint by them. */
  readonly sgr: readonly string[];
  readonly summary: object;
}
/** One application showing a probe scene. */
interface Session {
  readonly actor: Actor;
  /** Replace the scene by its active or inactive form. */
  show(on: boolean): Promise<void>;
  resize(columns: number, rows: number): Promise<void>;
  evidence(): Evidence;
  close(): Promise<void>;
}
interface Route {
  /** Why the route leaves the row out of its measurement, or null when it probes it. */
  exclusion(row: Row): string | null;
  /** The verdict of a row the route verifies another way than candidate versus control, else null. */
  special(row: Row): Promise<void> | null;
  open(row: Row, spec: Recipe, classes: string, on: boolean): Promise<Session>;
  close(): Promise<void>;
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
  /** The verdict of every probed row, in inventory order. */
  readonly verdicts: Readonly<Record<string, Verdict>>;
  readonly failing: readonly {
    readonly className: string;
    readonly failure: string;
  }[];
  readonly reportPath: string;
}

const root = new URL("../../../../../", import.meta.url);
const suffix = (route: RouteName): string => (route === "cell" ? "" : `-${route}`);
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
// OSC 12 sets the terminal's cursor colour, OSC 112 resets it: the caret colour is only written there.
const CURSOR_COLOR = new RegExp(`${String.fromCharCode(27)}\\](?:12;#[0-9a-f]{6}|112)`, "gu");
const DEFAULT_SIZE: readonly [number, number] = [80, 24];

/** The cell route: a headless native session whose admitted cell frame is read back. */
function cellRoute(): Route {
  let outputBytes = "";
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
  const takeOutput = (): string => {
    const bytes = outputBytes;
    outputBytes = "";
    return bytes;
  };
  const evidence = (mounted: RenderResult): Evidence => {
    const text = mounted.frame();
    // Observe the real bridge's admitted frame, not the selection-only projection.
    const result = spy.mock.results.at(-1);
    const frame: NativeFrameSnapshot | null | undefined =
      result?.type === "return"
        ? result.value.session?.lastAppliedCommit?.()?.nativeFrame
        : undefined;
    if (frame === undefined || frame === null) {
      throw new Error("native cell frame was not published");
    }
    // Style ids are per-frame interned: compare their partition of every cell, not the raw ids.
    const order = new Map<string, number>();
    const partition = frame.cells
      .map((cell) => {
        const known = order.get(cell.styleId) ?? order.size;
        order.set(cell.styleId, known);
        return known.toString(36);
      })
      .join("");
    const geometry = frame.spans.map((span) => [span.text, span.column, span.row, span.width]);
    const output = takeOutput();
    const sgr = [...new Set(output.match(SGR) ?? [])];
    const caret = output.match(CURSOR_COLOR)?.at(-1) ?? null;
    return {
      shape: JSON.stringify([frame.columns, partition, geometry, caret]),
      sgr,
      summary: {
        text,
        geometry,
        styleGroups: new Set(partition).size,
        partitionRows: partition.match(new RegExp(`.{1,${String(frame.columns)}}`, "gu")),
        sgr,
      },
    };
  };
  return {
    exclusion: (row) => row.exclusion,
    special: (row) => {
      const motion = motionVerifiers[row.className];
      if (motion !== undefined) {
        // A motion verifier fails when its samples over time do not differ as the utility says.
        return motion(takeOutput).catch((cause: unknown) => {
          throw new Finding("no effect", cause instanceof Error ? cause.message : String(cause));
        });
      }
      return isC8(row)
        ? Promise.reject(
            new Finding("deferred", "C8-deferred motion/transform execution; not browser-only"),
          )
        : null;
    },
    open: async (_row, spec, classes, on) => {
      const state = on ? "on" : "off";
      const [columns, rows] = spec.variant?.size?.[state] ?? DEFAULT_SIZE;
      const environment = spec.variant?.env?.[state];
      spy.mockClear();
      outputBytes = "";
      const mounted = await render(spec.scene(classes, on), {
        columns,
        rows,
        ...(environment === undefined ? {} : { styleEnvironment: environment }),
      });
      return {
        actor: mounted,
        show: (next) => mounted.rerender(spec.scene(classes, next)),
        resize: (nextColumns, nextRows) => mounted.user.resize(nextColumns, nextRows),
        evidence: () => evidence(mounted),
        close: () => mounted.unmount(),
      };
    },
    close: () => {
      spy.mockRestore();
      outputSpy.mockRestore();
      vi.unstubAllEnvs();
      return Promise.resolve();
    },
  };
}

/**
 * The Kitty route: the same scenes in a real application on a pseudo-terminal that answers like
 * a Kitty terminal, read back as the cells and the image pixels that terminal would show.
 */
async function kittyRoute(): Promise<Route> {
  const terminal = await openKittyTerminal({
    env: { SYTUI_LOG: `trace,file=${logPath}` },
  });
  let typed = "";
  // `user` settles after every write: that is when the typed bytes reach the terminal.
  const user = createUser(
    {
      feed: (bytes) => {
        typed += bytes;
      },
      columns: DEFAULT_SIZE[0],
      rows: DEFAULT_SIZE[1],
    },
    { emit: () => true, columns: DEFAULT_SIZE[0], rows: DEFAULT_SIZE[1] },
    async () => {
      const bytes = typed;
      typed = "";
      if (bytes !== "") await terminal.input(bytes);
    },
    () => Promise.resolve(),
    {
      advanceClock: () => {
        throw new Error("a real terminal session has no test motion clock");
      },
      frame: () => Promise.resolve(),
    },
  );
  return {
    exclusion: (row) => row.kittyExclusion,
    special: (row) => {
      const motion = kittyMotionVerifiers[row.className];
      if (motion !== undefined) {
        return motion({ terminal, user, row: row.id }).catch((cause: unknown) => {
          if (!(cause instanceof assert.AssertionError)) throw cause;
          throw new Finding("no effect", cause.message);
        });
      }
      // Motion rows without a verifier (a discrete transition, custom keyframes) wait for the engine.
      return row.category === "Transitions" || row.category === "Animations"
        ? Promise.reject(new Finding("deferred", "motion execution is not built; not browser-only"))
        : null;
    },
    open: async (row, spec, classes, on) => {
      const state = on ? "on" : "off";
      const environment = spec.variant?.env?.[state] ?? null;
      const mount = (columns: number, rows: number, shown: boolean): Promise<void> =>
        terminal.mount({
          row: row.id,
          classes,
          on: shown,
          environment,
          columns,
          rows,
        });
      let shown = on;
      const [columns, rows] = spec.variant?.size?.[state] ?? DEFAULT_SIZE;
      await mount(columns, rows, shown);
      return {
        actor: { user },
        show: async (next) => {
          shown = next;
          await terminal.show({ row: row.id, classes, on: next });
        },
        // A fresh session per size: after a live resize the application proves graphics again,
        // and that exchange with the terminal has no end a probe could wait for.
        resize: async (nextColumns, nextRows) => {
          await terminal.unmount();
          await mount(nextColumns, nextRows, shown);
        },
        evidence: () => ({ ...terminal.evidence(), sgr: [] }),
        close: () => terminal.unmount(),
      };
    },
    close: () => terminal.close(),
  };
}

/** Whether `next` writes an SGR code the earlier output never wrote (a visible paint change). */
const introduces = (next: Evidence, earlier: Evidence): boolean =>
  next.sgr.some((code) => !earlier.sgr.includes(code));

function differs(left: Evidence, right: Evidence, channel: Channel): boolean {
  return (
    left.shape !== right.shape ||
    (channel === "paint" && (introduces(left, right) || introduces(right, left)))
  );
}

function unsupportedSince(offset: number): string[] {
  return (
    readFileSync(logPath, "utf8")
      .slice(offset)
      .split("\n")
      // A `SYTUI_LIMIT_*` code is advice about a kept declaration (a drop shadow that follows the
      // box); only a refusal counts against the row.
      .filter(
        (line) =>
          line.includes('"event":"sytui.style.unsupported"') &&
          !line.includes('"code":"SYTUI_LIMIT_'),
      )
  );
}

/** A fresh session showing `classes` with the recipe's condition switched `on` or off. */
async function observe(
  route: Route,
  row: Row,
  spec: Recipe,
  classes: string,
  on: boolean,
  diagnostics: string[] | null,
): Promise<Evidence> {
  const logStart = readFileSync(logPath, "utf8").length;
  const session = await route.open(row, spec, classes, on);
  try {
    await spec.variant?.act?.(session.actor, on);
    return session.evidence();
  } finally {
    await session.close();
    if (diagnostics !== null) diagnostics.push(...unsupportedSince(logStart));
  }
}

/** One session that flips the condition live and back (not possible for environment). */
async function toggle(
  route: Route,
  row: Row,
  spec: Recipe,
  classes: string,
): Promise<{ off: Evidence; on: Evidence; restored: Evidence } | null> {
  const { variant } = spec;
  if (variant === null || variant.env !== undefined) return null;
  const session = await route.open(row, spec, classes, false);
  try {
    await variant.act?.(session.actor, false);
    const off = session.evidence();
    const flip = async (on: boolean): Promise<Evidence> => {
      if (variant.size === undefined) {
        await session.show(on);
        await variant.act?.(session.actor, on);
      } else {
        const [columns, rows] = on ? variant.size.on : variant.size.off;
        await session.resize(columns, rows);
      }
      return session.evidence();
    };
    const on = await flip(true);
    const restored = await flip(false);
    return { off, on, restored };
  } finally {
    await session.close();
  }
}

interface Outcome {
  readonly control?: Evidence;
  readonly inactive?: Evidence;
  readonly active?: Evidence;
  readonly restored?: Evidence;
}

async function verify(
  route: Route,
  row: Row,
  spec: Recipe,
  diagnostics: string[],
  seen: { -readonly [Key in keyof Outcome]: Outcome[Key] },
): Promise<void> {
  const special = route.special(row);
  if (special !== null) {
    await special;
    return;
  }
  const look = (classes: string, on: boolean, sink: string[] | null): Promise<Evidence> =>
    observe(route, row, spec, classes, on, sink);
  if (spec.variant === null) {
    seen.control = await look(spec.control, false, null);
    seen.inactive = await look(row.className, false, diagnostics);
    hold(
      differs(seen.inactive, seen.control, spec.channel),
      "no effect",
      `${spec.channel} contrasts with control`,
    );
    return;
  }
  const { variant } = spec;
  if (variant.activeOnly === true) {
    seen.control = await look(spec.control, true, null);
    seen.active = await look(row.className, true, diagnostics);
    hold(
      differs(seen.active, seen.control, spec.channel),
      "no effect",
      "active variant differs from control",
    );
    return;
  }
  const controlOff = await look(spec.control, false, null);
  seen.control = await look(spec.control, true, null);
  seen.inactive = await look(row.className, false, diagnostics);
  seen.active = await look(row.className, true, diagnostics);
  hold(
    differs(seen.active, seen.control, spec.channel),
    "no effect",
    "active variant differs from control",
  );
  hold(seen.inactive.shape === controlOff.shape, "partial", "inactive variant equals the control");
  const live = await toggle(route, row, spec, row.className);
  if (live === null) return;
  seen.restored = live.restored;
  hold(differs(live.on, live.off, spec.channel), "partial", "live activation changes evidence");
  hold(live.restored.shape === live.off.shape, "partial", "variant restores the inactive frame");
}

async function probeRow(
  route: Route,
  row: Row,
  compiler: TailwindCompiler,
): Promise<{ failure: string | null; verdict: Verdict; entry: object }> {
  const compiled = compiler.compileClasses(row.className);
  const records = compiled.records.filter((record) => record.candidate === row.className);
  const spec = recipe(row);
  const diagnostics: string[] = [];
  const seen: { -readonly [Key in keyof Outcome]: Outcome[Key] } = {};
  let failure: string | null = null;
  let verdict: Verdict = "works";
  try {
    assert.deepEqual(compiled.unknown, [], "official recognition");
    assert.deepEqual(compiled.unsupported, [], "condition/declaration record lowering");
    assert.ok(records.length > 0, "official program records");
    await verify(route, row, spec, diagnostics, seen);
  } catch (cause: unknown) {
    failure =
      cause instanceof Error
        ? `${cause.message}${cause.cause instanceof Error ? `: ${cause.cause.message}` : ""}`
        : String(cause);
    // Anything else is the harness failing (a session that never started, a model it cannot
    // read): it must fail the run, never be recorded as what the utility does.
    if (!(cause instanceof Finding) && !(cause instanceof assert.AssertionError)) throw cause;
    verdict = cause instanceof Finding ? cause.verdict : "rejected";
  }
  if (diagnostics.length > 0) {
    failure = `native admission/lowering diagnostic: ${[...new Set(diagnostics)].join("\n")}`;
    verdict = "rejected";
  }
  return {
    failure,
    verdict,
    entry: {
      ...row,
      scope: isC8(row) ? "C8" : "C3",
      result: failure === null ? "pass" : "fail",
      verdict,
      failure,
      official: {
        unknown: compiled.unknown,
        unsupported: compiled.unsupported,
        records,
      },
      diagnostics,
      evidence: {
        channel: spec.channel,
        control: seen.control?.summary ?? null,
        inactive: seen.inactive?.summary ?? null,
        active: seen.active?.summary ?? null,
        restored: seen.restored?.summary ?? null,
      },
    },
  };
}

const baselinePath = (route: RouteName): string =>
  fileURLToPath(new URL(`./baseline${suffix(route)}.json`, import.meta.url));

/** Rows that passed when the route's baseline was last recorded (`SYTUI_TEST_PROBE_UPDATE_BASELINE=1`). */
export function readBaseline(route: RouteName = "cell"): readonly string[] {
  const parsed: unknown = JSON.parse(readFileSync(baselinePath(route), "utf8"));
  assert.ok(typeof parsed === "object" && parsed !== null);
  return Object.entries(parsed)
    .filter(([, verdict]) => verdict === "works")
    .map(([name]) => name);
}

export async function measure(routeName: RouteName = "cell"): Promise<Measurement> {
  assert.equal(inventory.length, 209);
  assert.equal(new Set(inventory.map((row) => row.className)).size, 209);
  mkdirSync(new URL(".cache/", root), { recursive: true });
  writeFileSync(logPath, "");
  const reportPath = fileURLToPath(
    new URL(`.cache/tailwind-probe-matrix${suffix(routeName)}.json`, root),
  );
  const route = routeName === "cell" ? cellRoute() : await kittyRoute();
  const compiler = await createTailwindCompiler();
  const results: object[] = [];
  const families = new Map<string, Counts>();
  const passing: string[] = [];
  const verdicts: Record<string, Verdict> = {};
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
      const exclusion = route.exclusion(row);
      if (exclusion !== null) {
        excluded += 1;
        family.excluded += 1;
        results.push({ ...row, result: "excluded", evidence: exclusion });
        continue;
      }
      family.eligible += 1;
      const c3 = !isC8(row);
      if (c3) c3Eligible += 1;
      const { failure, verdict, entry } = await probeRow(route, row, compiler);
      results.push(entry);
      verdicts[row.className] = verdict;
      if (failure === null) {
        family.pass += 1;
        passing.push(row.className);
        if (c3) c3Pass += 1;
      } else {
        family.fail += 1;
        failing.push({ className: row.className, failure });
      }
    }
  } finally {
    await route.close();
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
    `${JSON.stringify({ route: routeName, totals, families: familyTotals, officialCSS: compiler.css, results }, null, 2)}\n`,
  );
  if (process.env.SYTUI_TEST_PROBE_UPDATE_BASELINE === "1") {
    writeFileSync(baselinePath(routeName), `${JSON.stringify(verdicts, null, 2)}\n`);
  }
  return {
    totals,
    families: familyTotals,
    passing,
    verdicts,
    failing,
    reportPath,
  };
}
