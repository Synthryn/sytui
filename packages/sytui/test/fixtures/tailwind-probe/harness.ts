import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import type { NativeFrameSnapshot } from "../../../src/host/index.ts";
import { rememberDigestsIn } from "../../../src/host/native-digest-memo.ts";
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
 * refuses the class.
 */
export const VERDICTS = ["works", "partial", "no effect", "rejected"] as const;
export type Verdict = (typeof VERDICTS)[number];

class Finding extends Error {
  readonly verdict: Exclude<Verdict, "works">;
  constructor(verdict: Exclude<Verdict, "works">, message: string) {
    super(message);
    this.verdict = verdict;
  }
}

function check(condition: boolean, verdict: Exclude<Verdict, "works">, message: string): void {
  if (!condition) throw new Finding(verdict, message);
}

interface Evidence {
  readonly shape: string;
  /** SGR codes written while the scene was shown; only the cell route compares paint by them. */
  readonly sgr: readonly string[];
  readonly summary: object;
}
interface Session {
  readonly actor: Actor;
  show(on: boolean): Promise<void>;
  resize(columns: number, rows: number): Promise<void>;
  evidence(): Evidence;
  close(): Promise<void>;
}
interface Route {
  /** Runs a row the route verifies another way than candidate versus control, else null. */
  ownCheck(row: Row): Promise<void> | null;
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
export interface Finished {
  readonly verdict: Verdict;
  /** Why the verdict is not `works`, else empty. */
  readonly failure: string;
}
export interface Matrix {
  /** Measure one row. `signal` ends a measurement that hangs, and the route's session with it. */
  probe(row: Row, signal: AbortSignal): Promise<Finished>;
  /** Write the report, and the baseline when asked to and every row was measured. */
  close(): Promise<void>;
}

const root = new URL("../../../../../", import.meta.url);
const suffix = (route: RouteName): string => (route === "cell" ? "" : `-${route}`);
// Unique per run: the matrix and Kitty tests may measure in parallel.
const logPath = fileURLToPath(new URL(`.cache/tailwind-probe-${randomUUID()}.jsonl`, root));
const digestsPath = `${logPath}.digests`;
const SGR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");
// OSC 12 sets the terminal's cursor colour, OSC 112 resets it: the caret colour is only written there.
const CURSOR_COLOR = new RegExp(`${String.fromCharCode(27)}\\](?:12;#[0-9a-f]{6}|112)`, "gu");
const DEFAULT_SIZE: readonly [number, number] = [80, 24];

/** The cell route: a headless native session whose admitted cell frame is read back. */
function cellRoute(): Route {
  let outputBytes = "";
  vi.stubEnv("SYTUI_LOG", `trace,file=${logPath}`);
  // Every scene starts a session: verify the native binary once, not for each of them.
  rememberDigestsIn(digestsPath);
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
    ownCheck: (row) => {
      const motion = motionVerifiers[row.className];
      if (motion !== undefined) {
        // A motion verifier fails when its samples over time do not differ as the utility says.
        return motion(takeOutput).catch((cause: unknown) => {
          throw new Finding("no effect", cause instanceof Error ? cause.message : String(cause));
        });
      }
      return null;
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
    {
      advanceClock: () => {
        throw new Error("a real terminal session has no test motion clock");
      },
      frame: () => Promise.resolve(),
      nextGesture: () => undefined,
    },
  );
  return {
    ownCheck: (row) => {
      const motion = kittyMotionVerifiers[row.className];
      if (motion !== undefined) {
        return motion({ terminal, user, row: row.id }).catch((cause: unknown) => {
          if (!(cause instanceof assert.AssertionError)) throw cause;
          throw new Finding("no effect", cause.message);
        });
      }
      return null;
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
    readFileSync(logPath)
      .subarray(offset)
      .toString()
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
  const logStart = statSync(logPath).size;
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

/** Where two shapes part, for a failure only a slow machine shows. */
function firstDifference(before: string, after: string): string {
  let at = 0;
  while (at < before.length && before[at] === after[at]) at += 1;
  const around = (shape: string): string => shape.slice(Math.max(0, at - 200), at + 400);
  return `; at ${String(at)} before: ${around(before)} after: ${around(after)}`;
}

async function verify(
  route: Route,
  row: Row,
  spec: Recipe,
  diagnostics: string[],
  seen: { -readonly [Key in keyof Outcome]: Outcome[Key] },
): Promise<void> {
  const ownCheck = route.ownCheck(row);
  if (ownCheck !== null) {
    await ownCheck;
    return;
  }
  const look = (classes: string, on: boolean, sink: string[] | null): Promise<Evidence> =>
    observe(route, row, spec, classes, on, sink);
  if (spec.variant === null) {
    seen.control = await look(spec.control, false, null);
    seen.inactive = await look(row.className, false, diagnostics);
    check(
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
    check(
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
  check(
    differs(seen.active, seen.control, spec.channel),
    "no effect",
    "active variant differs from control",
  );
  check(
    seen.inactive.shape === controlOff.shape,
    "partial",
    `inactive variant equals the control${firstDifference(controlOff.shape, seen.inactive.shape)}`,
  );
  const live = await toggle(route, row, spec, row.className);
  if (live === null) return;
  seen.restored = live.restored;
  check(differs(live.on, live.off, spec.channel), "partial", "live activation changes evidence");
  check(
    live.restored.shape === live.off.shape,
    "partial",
    `variant restores the inactive frame${firstDifference(live.off.shape, live.restored.shape)}`,
  );
}

async function probeRow(
  route: Route,
  row: Row,
  compiler: TailwindCompiler,
): Promise<Finished & { readonly entry: object }> {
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
    failure: failure ?? "",
    verdict,
    entry: {
      ...row,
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

/** Every row's verdict when the route's baseline was last recorded (`SYTUI_TEST_PROBE_UPDATE_BASELINE=1`). */
export function readBaseline(route: RouteName): ReadonlyMap<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(baselinePath(route), "utf8"));
  assert.ok(typeof parsed === "object" && parsed !== null);
  return new Map(Object.entries(parsed));
}

/** Why the route leaves the row out of its measurement, or null when it probes it. */
const exclusionOf = (route: RouteName, row: Row): string | null =>
  route === "cell" ? row.exclusion : row.kittyExclusion;

/** The rows the route measures. */
export function probedRows(route: RouteName): readonly Row[] {
  assert.equal(inventory.length, 208);
  assert.equal(new Set(inventory.map((row) => row.className)).size, 208);
  return inventory.filter((row) => exclusionOf(route, row) === null);
}

function writeReport(
  routeName: RouteName,
  officialCSS: string,
  measured: ReadonlyMap<string, Finished & { readonly entry: object }>,
): void {
  const families: Record<string, Counts> = {};
  const results: object[] = [];
  let pass = 0;
  for (const row of inventory) {
    const exclusion = exclusionOf(routeName, row);
    const finished = measured.get(row.className);
    if (exclusion === null && finished === undefined) continue;
    const family = (families[row.category] ??= {
      total: 0,
      excluded: 0,
      eligible: 0,
      pass: 0,
      fail: 0,
    });
    family.total += 1;
    if (finished === undefined) {
      family.excluded += 1;
      results.push({ ...row, result: "excluded", evidence: exclusion });
      continue;
    }
    family.eligible += 1;
    if (finished.failure === "") {
      family.pass += 1;
      pass += 1;
    } else family.fail += 1;
    results.push(finished.entry);
  }
  const eligible = measured.size;
  const totals = {
    total: results.length,
    excluded: results.length - eligible,
    eligible,
    pass,
    fail: eligible - pass,
    fullRatio: pass / eligible,
  };
  writeFileSync(
    fileURLToPath(new URL(`.cache/tailwind-probe-matrix${suffix(routeName)}.json`, root)),
    `${JSON.stringify({ route: routeName, totals, families, officialCSS, results }, null, 2)}\n`,
  );
}

/**
 * The rows of one route. The Kitty route's scene server serves them all; the cell route spies on
 * this process, and Vitest undoes that after every test, so each row installs it anew.
 */
export async function openMatrix(routeName: RouteName): Promise<Matrix> {
  mkdirSync(new URL(".cache/", root), { recursive: true });
  writeFileSync(logPath, "");
  const compiler = await createTailwindCompiler();
  const openRoute = async (): Promise<Route> => (routeName === "cell" ? cellRoute() : kittyRoute());
  let route: Route | null = null;
  const measured = new Map<string, Finished & { readonly entry: object }>();
  return {
    probe: async (row, signal) => {
      const current = (route ??= await openRoute());
      // After a hang or a harness failure the session is in an unknown state: the next row opens
      // its own, so one bad row fails alone.
      const discard = (): Promise<void> => {
        if (route === current) route = null;
        return current.close();
      };
      const abandon = (): void => void discard();
      signal.addEventListener("abort", abandon, { once: true });
      try {
        const finished = await probeRow(current, row, compiler);
        measured.set(row.className, finished);
        if (routeName === "cell") await discard();
        return finished;
      } catch (cause: unknown) {
        await discard();
        throw cause;
      } finally {
        signal.removeEventListener("abort", abandon);
      }
    },
    close: async () => {
      await route?.close();
      rememberDigestsIn(undefined);
      rmSync(logPath, { force: true });
      rmSync(digestsPath, { force: true });
      writeReport(routeName, compiler.css, measured);
      if (
        process.env.SYTUI_TEST_PROBE_UPDATE_BASELINE === "1" &&
        measured.size === probedRows(routeName).length
      ) {
        const verdicts = Object.fromEntries(
          probedRows(routeName).map((row) => [row.className, measured.get(row.className)?.verdict]),
        );
        writeFileSync(baselinePath(routeName), `${JSON.stringify(verdicts, null, 2)}\n`);
      }
    },
  };
}
