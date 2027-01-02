/**
 * `@synthryn/sytui/testing`: render an app in memory and drive it.
 *
 * @packageDocumentation
 * @public
 */
import { stripVTControlCharacters } from "node:util";
import { observeRejection } from "./runtime/promise-observation.ts";
import { createAppServices } from "./app-services.ts";
import type { InlineScreen } from "./host/inline-screen.ts";
import { InlineBridge } from "./inline-bridge.ts";
import { setImmediate } from "node:timers/promises";
import { settle } from "./settled.ts";
import type { ReactNode } from "react";
import type { RunOptions } from "./react-app.ts";

import { observedHeadlessNativeSession } from "./native-public-bridge.ts";
import { createDirectAppAssembly } from "./direct-app-assembly.ts";
import type {
  ScreenMode,
  SytuiApp,
  SytuiFrameAccessibility,
  SytuiTerminalDimensions,
} from "./facade-types.ts";
import { createSourceApp } from "./host-app.ts";
import {
  driveTimers,
  releaseSessionHolds,
  startEngineTimer,
  type TimerDriver,
} from "./runtime/timers.ts";
import type { ScrollFeel } from "./direct-scroll.ts";
import type { AppTailwindOptions } from "./tailwind/compiler.ts";
import type { SytuiTheme } from "./public-types.ts";
import type { StyleEnvironment } from "./public-types-style.ts";
import { createScreen, frameText, type Screen } from "./testing-screen.ts";
import { TestInputStream, TestOutputStream } from "./testing-streams.ts";
import { createUser, type User } from "./testing-user.ts";
import { screenAnsi, screenHtml } from "./testing-export.ts";
import { registerUsableProbe } from "./testing-usable.ts";
import { append } from "./runtime/append.ts";

export type {
  PointerAction,
  PointerButton,
  PointerInput,
  PointerModifier,
  User,
} from "./testing-user.ts";
export type { ScrollFeel } from "./direct-scroll.ts";
export { expectUsable } from "./testing-usable.ts";
export { waitFor, type WaitForOptions } from "./testing-wait.ts";
export type { VirtualCell as TerminalCell } from "./testing-virtual-screen.ts";
export type {
  RoleQueryOptions,
  Screen,
  TestHandle,
  TestIdHandle,
  TextMatcher,
  TextQueryOptions,
} from "./testing-screen.ts";

export interface RenderOptions {
  /** Terminal width in cells. Default 80. */
  readonly columns?: number;
  /** Terminal height in rows. Default 24. */
  readonly rows?: number;
  readonly theme?: SytuiTheme;
  /** Fail on unsupported utility tokens instead of dropping them with a warning. */
  readonly strictUtilities?: boolean;
  /** The application's own Tailwind `@theme` and `@custom-variant` entries, and `preflight`. */
  readonly tailwind?: AppTailwindOptions;
  /** `run`'s `openLinks`: whether a link without a handler opens its address. Default true. */
  readonly openLinks?: boolean;
  /**
   * Terminal preferences and capabilities feeding `dark:`, `motion-*:`, `pointer-*:`,
   * `forced-colors:` and similar variants. The harness draws 256 colours unless `colorDepth` asks
   * for another depth.
   */
  readonly styleEnvironment?: StyleEnvironment;
  /**
   * `"kitty"`: the app answers as on the pixel route, while the frames stay text. `pixel:` applies
   * and `cell:` does not, `useEnvironment().graphics.renderer` says `kitty`, and components draw as
   * they do there. No picture is drawn: surfaces, images and pixel text do not show, text stands on
   * whole cells and `translate` does not move it. `@synthryn/sytui/testing/pixels` captures those.
   * Default `"cell"`.
   */
  readonly renderer?: "cell" | "kitty";
  /**
   * Wheel acceleration and gliding, with the clock they run on. The harness defaults to one row per
   * wheel report and no gliding, so `user.scroll(target, rows)` moves exactly `rows`.
   */
  readonly scrollFeel?: ScrollFeel;
  /** `run`'s `keymap`. */
  readonly keymap?: RunOptions["keymap"];
  /** `run`'s `keymapOptions`. */
  readonly keymapOptions?: RunOptions["keymapOptions"];
  /** `run`'s `onError`: told of what event handlers throw. */
  readonly onError?: (error: unknown) => void;
  /** `"split-footer"` runs the app as an inline footer under the terminal's own scrollback. */
  readonly screenMode?: ScreenMode;
  /** Footer rows in split-footer mode; `"auto"` follows the content height. */
  readonly footerHeight?: number | "auto";
  /** Cap for `footerHeight: "auto"`. */
  readonly footerMaxHeight?: number;
}

export interface RenderResult {
  readonly user: User;
  readonly screen: Screen;
  readonly getByText: Screen["getByText"];
  readonly queryByText: Screen["queryByText"];
  readonly findByText: Screen["findByText"];
  readonly getByRole: Screen["getByRole"];
  readonly queryByRole: Screen["queryByRole"];
  readonly findByRole: Screen["findByRole"];
  readonly getAllByText: Screen["getAllByText"];
  readonly queryAllByText: Screen["queryAllByText"];
  readonly findAllByText: Screen["findAllByText"];
  readonly getAllByRole: Screen["getAllByRole"];
  readonly queryAllByRole: Screen["queryAllByRole"];
  readonly findAllByRole: Screen["findAllByRole"];
  readonly getByTestId: Screen["getByTestId"];
  readonly queryByTestId: Screen["queryByTestId"];
  readonly findByTestId: Screen["findByTestId"];
  readonly getAllByTestId: Screen["getAllByTestId"];
  readonly queryAllByTestId: Screen["queryAllByTestId"];
  readonly findAllByTestId: Screen["findAllByTestId"];
  readonly focused: Screen["focused"];
  readonly cellAt: Screen["cellAt"];
  /** Replace the rendered tree; state of components that stay mounted is kept. */
  rerender: (element: ReactNode) => Promise<void>;
  /** End the React tree and close the terminal session. Idempotent. */
  unmount: () => Promise<void>;
  /** Plain-text rows written above the footer so far, oldest first (split-footer mode). */
  scrollback: () => string[];
  /** Rows the footer currently takes (split-footer mode; 0 before the first commit). */
  footerRows: () => number;
  /** The visible text of the current frame, one line per row, trailing blanks removed. */
  frame: () => string;
  /** What the terminal shows, with colours and attributes, as ANSI text. */
  ansi: () => string;
  /** What the terminal shows, with colours and attributes, as a `<pre>` element. */
  html: () => string;
}

const DEFAULT_SIZE: SytuiTerminalDimensions = { columns: 80, rows: 24 };
const SETTLE_LIMIT = 64;
const RESOURCE_PROFILE = {
  profileId: "sytui-testing",
  revision: "0.1" as const,
  outputBytes: 1_048_576,
  terminalOperations: 4_096,
  writeBoundaries: 4_096,
};

/**
 * A test app never keeps the process alive by itself, so a test that fails before `unmount` still
 * ends; work awaited through the harness does.
 */
async function holding<Result>(work: () => Promise<Result>): Promise<Result> {
  const hold = startEngineTimer(() => undefined, 2 ** 31 - 1);
  try {
    return await work();
  } finally {
    hold.cancel();
  }
}

async function listening(input: TestInputStream): Promise<void> {
  for (let attempt = 0; attempt < SETTLE_LIMIT; attempt += 1) {
    if (input.listenerCount("data") > 0) return;
    await setImmediate();
  }
  throw new Error("render: the application did not start reading input");
}

/**
 * Moves the motion clock and the component timers together. Clicks count by it too, not by how
 * fast the machine runs the test.
 */
function createTestClock(
  motion: () => ((millis: number) => void) | undefined,
  timers: TimerDriver,
): {
  now: () => number;
  advance: (millis: number, settle: () => Promise<void>) => Promise<void>;
  nextGesture: () => void;
} {
  let now = 0;
  const move = (millis: number): void => {
    const advance = motion();
    if (advance === undefined) throw new Error("user.advanceTime: no native session");
    advance(millis);
    now += millis;
  };
  return {
    now: () => now,
    advance: async (millis, settled) => {
      let remaining = millis;
      // Each timer runs at its own time: what it starts is animated and timed from there.
      for (let passed = timers.runNext(remaining); passed !== null;) {
        move(passed);
        remaining -= passed;
        await settled();
        passed = timers.runNext(remaining);
      }
      timers.pass(remaining);
      move(remaining);
    },
    nextGesture: () => {
      now += 1000;
    },
  };
}

/** The terminal's side of a split footer: rows written above it are kept as plain text. */
function recordedScreen(written: string[], setFooterRows: (rows: number) => void): InlineScreen {
  return {
    writeAbove: (lines, _underway, frame) => {
      if (frame !== undefined) setFooterRows(frame.footerRows);
      append(
        written,
        lines.map((line) => stripVTControlCharacters(line)),
      );
      return Promise.resolve();
    },
    setFooterRows: (next) => {
      setFooterRows(next);
      return Promise.resolve();
    },
    disturbances: () => 0,
    placeFooter: () => undefined,
    report: () => Promise.resolve(),
    rewriteAbove: () => Promise.resolve(),
    clearScrollback: () => {
      written.length = 0;
      return Promise.resolve();
    },
  };
}

/** The terminal the harness pretends to be: 256 colours unless the test asks for more. */
function terminalEnvironment(options: RenderOptions) {
  return {
    inputIsTTY: true,
    noColor: false,
    outputIsTTY: true,
    platform: "linux",
    rawModeAvailable: true,
    term: "xterm-256color",
    ...(options.styleEnvironment?.colorDepth === "truecolor" ? { colorTerm: "truecolor" } : {}),
  };
}

function footerOptions({ screenMode, footerHeight, footerMaxHeight }: RenderOptions) {
  return {
    ...(screenMode === undefined ? {} : { screenMode }),
    ...(footerHeight === undefined ? {} : { footerHeight }),
    ...(footerMaxHeight === undefined ? {} : { footerMaxHeight }),
  };
}

/** When the run itself failed, `cause` may only say that the app was closing: the reason. */
function failureOf(running: Promise<unknown>, cause: unknown): Promise<unknown> {
  return running.then(
    () => cause,
    (failure: unknown) => failure,
  );
}

/** The render options the assembly takes as `run` does. */
function passedToAssembly(options: RenderOptions) {
  return {
    ...(options.footerHeight === "auto" ? { fitHeight: true } : {}),
    ...(options.strictUtilities === undefined ? {} : { strictUtilities: options.strictUtilities }),
    ...(options.tailwind === undefined ? {} : { tailwind: options.tailwind }),
    openLinks: options.openLinks ?? true,
  };
}

/**
 * Mount a React tree on the direct path of a real native session behind scripted
 * terminal streams, and return the queries and user events that drive it.
 */
export async function render(
  element: ReactNode,
  options: RenderOptions = {},
): Promise<RenderResult> {
  const { columns = DEFAULT_SIZE.columns, rows = DEFAULT_SIZE.rows } = options;
  const input = new TestInputStream(columns, rows);
  const output = new TestOutputStream(columns, rows);
  const written: string[] = [];
  // A split footer starts one row tall.
  let footerRows = options.screenMode === "split-footer" ? 1 : 0;
  const inline = new InlineBridge({
    screen: recordedScreen(written, (next) => {
      footerRows = next;
    }),
  });
  let advanceClock: ((millis: number) => void) | undefined;
  // Before the tree mounts, so the timers it starts are driven too.
  const timers = driveTimers();
  const clock = createTestClock(() => advanceClock, timers);
  let committed: SytuiFrameAccessibility | null = null;
  const assembly = createDirectAppAssembly({
    ...(options.theme === undefined ? {} : { theme: options.theme }),
    app: createAppServices({
      exit: () => undefined,
      started: () => app,
      notifications: () => ({ route: "auto", bell: true }),
      inline,
    }),
    ...passedToAssembly(options),
    scrollFeel: options.scrollFeel ?? { notchRows: 1, animate: false },
    clickClock: clock.now,
    ...(options.onError === undefined ? {} : { onError: options.onError }),
  });
  await assembly.ready.catch((cause: unknown) => {
    timers.release();
    assembly.unmount();
    throw cause;
  });
  assembly.render(element);
  const app: SytuiApp<null> = createSourceApp({
    inline,
    advanced: {
      ...footerOptions(options),
      nativeSession: observedHeadlessNativeSession((session) => {
        advanceClock = session.testAdvanceMotionClock?.bind(session);
      }, options.renderer === "kitty"),
      environment: terminalEnvironment(options),
      input,
      output,
      resourceProfile: RESOURCE_PROFILE,
    },
    ...(options.theme === undefined ? {} : { theme: options.theme }),
    ...(options.keymap === undefined ? {} : { keymap: options.keymap }),
    ...(options.keymapOptions === undefined ? {} : { keymapOptions: options.keymapOptions }),
    ...(options.styleEnvironment === undefined
      ? {}
      : { render: { styleEnvironment: options.styleEnvironment } }),
    onFrameAccessibility: (frame) => {
      committed = frame;
    },
    actions: assembly.actionRegistry,
    source: assembly.source,
  });
  const settled = (): Promise<void> => holding(() => settle(app));
  const restoreHolds = releaseSessionHolds();
  let closing: Promise<void> | null = null;
  // `start()` alone only primes a few input reads; the run loop keeps reading for the whole session.
  const running = app.run();
  observeRejection(running);
  const unmount = (): Promise<void> => {
    closing ??= holding(async () => {
      assembly.unmount();
      await app.close();
      await running;
    }).finally(() => {
      timers.release();
      restoreHolds();
    });
    return closing;
  };
  try {
    // Idle does not cover a session still opening: wait for `start`, which ends with the first frame.
    await holding(() => Promise.race([listening(input).then(() => app.start()), running]));
    await settled();
    // Freeze the motion clock at its current reading: from here only `user.advanceTime` moves it.
    advanceClock?.(0);
  } catch (cause: unknown) {
    await unmount().catch(() => undefined);
    throw await failureOf(running, cause);
  }
  const screen = createScreen(
    app,
    settled,
    (column, row) => output.cellAt(column, row),
    () => committed,
  );
  const view: RenderResult = Object.freeze({
    user: createUser(input, output, settled, {
      ...clock,
      frame: () => holding(async () => void (await app.invalidate())),
    }),
    screen,
    ...screen,
    rerender: async (next: ReactNode) => {
      assembly.render(next);
      await holding(() => app.invalidate());
      await settled();
    },
    unmount,
    scrollback: () => [...written],
    footerRows: () => footerRows,
    frame: () => frameText(app),
    ansi: () => screenAnsi(output.snapshot()),
    html: () => screenHtml(output.snapshot()),
  });
  registerUsableProbe(view, {
    committed: () => committed,
    screen: () => output.snapshot(),
    leftOutOfTabOrder: assembly.leftOutOfTabOrder,
    namedByAria: assembly.namedByAria,
  });
  return view;
}
