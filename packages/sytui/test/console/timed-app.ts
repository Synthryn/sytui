import type { ReactElement } from "react";
import { onTestFinished } from "vitest";
import { createTimingSource } from "../../src/console/timing.ts";
import type { AppConsole, ConsoleAppView } from "../../src/console/port.ts";
import type { TimingSource } from "../../src/console/sources.ts";
import type { FrameRecord, InputRecord, ResizeRecord } from "../../src/console/schema.ts";
import { createDirectAppAssembly } from "../../src/direct-app-assembly.ts";
import type { SytuiApp } from "../../src/facade-types.ts";
import { createSourceApp } from "../../src/host-app.ts";
import type { ResolvedProfile } from "../../src/profile/index.ts";
import { appOptions, TestInput, TestOutput, waitForInput } from "../public-facade-fixtures.ts";

type TimingRecord = FrameRecord | ResizeRecord | InputRecord;

export const framesIn = (records: readonly TimingRecord[]): FrameRecord[] =>
  records.filter((record) => record.type === "frame");
export const resizesIn = (records: readonly TimingRecord[]): ResizeRecord[] =>
  records.filter((record) => record.type === "resize");

export function inputIn(records: readonly TimingRecord[]): InputRecord {
  const last = records.at(-1);
  if (last?.type !== "input") throw new Error("the answer does not end with the input record");
  return last;
}

export interface TimedApp {
  readonly app: SytuiApp<null>;
  readonly input: TestInput;
  readonly output: TestOutput;
  readonly timing: TimingSource;
  readonly view: ConsoleAppView;
  /** Ends what profiling writes, as the end of `run()` does. */
  readonly finish: () => void;
  /** What a viewer reads once the app has nothing left to draw. */
  readonly settled: () => Promise<readonly TimingRecord[]>;
  readonly type: (bytes: string) => Promise<readonly TimingRecord[]>;
  readonly resize: (columns: number, rows: number) => void;
  readonly close: () => Promise<void>;
}

/** A running app on a 20x4 terminal, recorded as its console records it. */
export async function timedApp(
  element: ReactElement,
  own: ResolvedProfile | null = null,
  timing: TimingSource = createTimingSource(),
): Promise<TimedApp> {
  const input = new TestInput();
  const output = new TestOutput();
  let view: ConsoleAppView | null = null;
  const appConsole: AppConsole = {
    profile: (profile) => timing.profile(profile),
    attach: (next) => {
      view = next;
      timing.attach(next);
    },
    started: () => undefined,
    committed: (commit) => timing.committed(commit),
    resized: (columns, rows) => timing.resized(columns, rows),
    close: () => timing.close(),
  };
  const assembly = createDirectAppAssembly({ profile: appConsole.profile(own) });
  assembly.render(element);
  const app = createSourceApp({
    ...appOptions(input, output),
    actions: assembly.actionRegistry,
    source: assembly.source,
    console: appConsole,
  });
  const running = app.run();
  let closing: Promise<void> | null = null;
  const close = (): Promise<void> =>
    (closing ??= (async () => {
      assembly.unmount();
      await app.close();
      await running;
    })());
  onTestFinished(close);
  await waitForInput(input);
  await app.start();
  await app.whenIdle();
  if (view === null) throw new Error("the app did not attach its console");
  const settled = async (): Promise<readonly TimingRecord[]> => {
    // Input and resizes are taken a turn after they arrive.
    await new Promise((resolve) => setImmediate(resolve));
    await app.whenIdle();
    return timing.read({ kind: "frames", limit: 120 });
  };
  return {
    app,
    input,
    output,
    timing,
    view,
    finish: () => void assembly.profiler?.finish(),
    settled,
    type: (bytes) => {
      input.emit("data", bytes);
      return settled();
    },
    resize: (columns, rows) => {
      output.columns = columns;
      output.rows = rows;
      output.emit("resize");
    },
    close,
  };
}
