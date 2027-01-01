import type { ReactNode } from "react";
import { createAppServices } from "../../src/app-services.ts";
import type { ConsoleCommand } from "../../src/console/commands-arguments.ts";
import { openAppConsole } from "../../src/console/start.ts";
import { createDirectAppAssembly } from "../../src/direct-app-assembly.ts";
import type { SytuiApp } from "../../src/facade-types.ts";
import { createSourceApp } from "../../src/host-app.ts";
import type { NativeAppliedCommit, NativeFrameSnapshot } from "../../src/host/index.ts";
import { InlineBridge } from "../../src/inline-bridge.ts";
import type { ResolvedProfile } from "../../src/profile/index.ts";
import { observeRejection } from "../../src/runtime/promise-observation.ts";
import { isRecord } from "../../src/runtime/guards.ts";
import { at } from "../../src/runtime/indexed.ts";
import { styleReader } from "../../src/console/svg-style.ts";
import { settle } from "../../src/settled.ts";
import { TestInputStream, TestOutputStream } from "../../src/testing-streams.ts";
import { command, fakeClock, found, testPlace } from "./start-support.ts";

export const KEYS = {
  toggle: "\u001b[24;2~",
  escape: "\u001b[27u",
  tab: "\t",
  backTab: "\u001b[Z",
  up: "\u001b[A",
  down: "\u001b[B",
  right: "\u001b[C",
  left: "\u001b[D",
  pageDown: "\u001b[6~",
  pageUp: "\u001b[5~",
};

/** A mouse report as a terminal sends it: a move has no button down. */
export const mouse = (
  what: "move" | "press" | "release" | "wheel",
  column: number,
  row: number,
): string =>
  `\u001b[<${{ move: 35, press: 0, release: 0, wheel: 65 }[what]};${column + 1};${row + 1}${
    what === "release" ? "m" : "M"
  }`;

export interface ConsoledApp {
  readonly app: SytuiApp<null>;
  /** What the terminal shows, the overlay included, one string per row. */
  readonly seen: () => readonly string[];
  /** The colour behind a cell. */
  readonly ground: (column: number, row: number) => string | null;
  readonly type: (bytes: string) => Promise<void>;
  /** What a command prints, one parsed line each. */
  readonly ask: (name: ConsoleCommand, ...flags: string[]) => Promise<readonly Answer[]>;
  readonly rerender: (element: ReactNode) => Promise<void>;
}

export type Answer = Readonly<Record<string, unknown>>;

const open = new Set<() => Promise<void>>();

export async function closeConsoled(): Promise<void> {
  for (const close of open) await close();
  open.clear();
}

/** A real app with its real console, as `run()` gives it one, and a folder of its own. */
export async function consoled(
  element: ReactNode,
  {
    columns = 80,
    rows = 24,
    ascii = false,
    profile = null,
    selection,
  }: {
    readonly columns?: number;
    readonly rows?: number;
    readonly ascii?: boolean;
    readonly profile?: ResolvedProfile | null;
    readonly selection?: NonNullable<Parameters<typeof createSourceApp>[0]["textSelection"]>;
  } = {},
): Promise<ConsoledApp> {
  const clock = fakeClock();
  const place = testPlace(clock);
  const input = new TestInputStream(columns, rows);
  const output = new TestOutputStream(columns, rows);
  const appConsole = await openAppConsole("demo", { place, clock });
  if (appConsole === null) throw new Error("the console did not open");
  await found(place);
  let last: NativeAppliedCommit | null = null;
  const assembly = createDirectAppAssembly({
    profile: appConsole.profile(profile),
    app: createAppServices({
      exit: () => undefined,
      started: () => app,
      notifications: () => ({ route: "auto", bell: true }),
      inline: new InlineBridge(),
    }),
  });
  await assembly.ready;
  assembly.render(element);
  const app: SytuiApp<null> = createSourceApp({
    advanced: {
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      input,
      output,
    },
    actions: assembly.actionRegistry,
    styleEnvironment: { colorDepth: "truecolor", mouse: true, ascii },
    source: assembly.source,
    ...(selection === undefined ? {} : { textSelection: selection }),
    console: {
      ...appConsole,
      committed: (commit) => {
        last = commit;
        appConsole.committed(commit);
      },
    },
  });
  const running = app.run();
  observeRejection(running);
  appConsole.started(app);
  await app.start();
  await settle(app);
  open.add(async () => {
    assembly.unmount();
    await app.close();
    await running;
    appConsole.close();
    place.remove();
  });
  const frame = (): NativeFrameSnapshot => {
    const drawn = last?.nativeFrame;
    if (drawn === undefined) throw new Error("the app drew nothing");
    return drawn;
  };
  return {
    app,
    ground: (column, row) => {
      const { cells, columns: width } = frame();
      return styleReader()(at(cells, row * width + column).styleId).background;
    },
    seen: () => {
      const { spans, rows: count } = frame();
      return Array.from({ length: count }, (_row, row) =>
        spans
          .filter((span) => span.row === row)
          .toSorted((a, b) => a.column - b.column)
          .reduce((text, span) => text.padEnd(span.column) + span.text, "")
          .trimEnd(),
      );
    },
    type: async (bytes) => {
      input.feed(bytes);
      await settle(app);
    },
    ask: async (name, ...flags) => {
      // What is printed waits for the next frame or a moment, in case a password is in it.
      clock.pass(1000);
      const { out } = await command(place, clock, name, "--json", ...flags);
      return out
        .split("\n")
        .filter((line) => line !== "")
        .map((line): Answer => {
          const answer: unknown = JSON.parse(line);
          if (!isRecord(answer)) throw new TypeError(`no record: ${line}`);
          return answer;
        });
    },
    rerender: async (next) => {
      assembly.render(next);
      await app.invalidate();
      await settle(app);
    },
  };
}
