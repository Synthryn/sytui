import type { ConsoleAppView } from "../../src/console/port.ts";
import type { SytuiApp, SytuiFrameAccessibility } from "../../src/facade-types.ts";
import type { NativeAppliedCommit, NativeSessionHandle } from "../../src/host/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { elementOf, type Box } from "./box.ts";
import type { Engine } from "./engine.ts";
import { KEYS, type Step } from "./page.ts";
import { reportOf, type Report } from "./report.ts";

export interface Size {
  readonly columns: number;
  readonly rows: number;
}

/** A page in a running app. */
export interface PageSession {
  /** Does `steps` before the next frame, with the page as it is after them. */
  readonly take: (steps: readonly Step[], root: Box) => Promise<void>;
  /** Everything the app tells about the positions of the frame it shows. */
  readonly report: () => Report;
  /** Where each box that scrolls is scrolled to. */
  readonly offsets: () => ReadonlyMap<number, { readonly row: number; readonly column: number }>;
  readonly close: () => Promise<void>;
}

interface Opening extends Size {
  readonly root: Box;
  /** As on a terminal that draws pictures. */
  readonly pictures: boolean;
  /** With lengths between cells and more; see `Mounting`. */
  readonly odd?: boolean;
  /** The offsets the page starts at; it follows no end then. */
  readonly startAt?: (id: number) => { readonly row: number; readonly column: number } | undefined;
}

const TERMINAL = {
  inputIsTTY: true,
  noColor: false,
  outputIsTTY: true,
  platform: "linux",
  rawModeAvailable: true,
  term: "xterm-256color",
} as const;

/** A mouse report at a cell counted from zero. */
const mouse = (code: number, [column = 0, row = 0]: readonly number[], final = "M"): string =>
  `\u001b[<${String(code)};${String(column + 1)};${String(row + 1)}${final}`;

function bytesOf(step: Step): string {
  if (step.do === "wheel") {
    const notch = mouse(step.rows > 0 ? 65 : 64, [step.column, step.row]);
    return notch.repeat(Math.abs(step.rows));
  }
  if (step.do === "key") return KEYS[step.key];
  if (step.do !== "drag") return "";
  const between = step.from.map((from, axis) => Math.round((from + (step.to[axis] ?? 0)) / 2));
  return [
    mouse(35, step.from),
    mouse(0, step.from),
    mouse(32, between),
    mouse(32, step.to),
    mouse(0, step.to, "m"),
  ].join("");
}

function scrollBy(step: Step, handles: ReadonlyMap<number, DirectHandle>): void {
  if (step.do === "scroll") {
    const { row, column } = step;
    handles.get(step.id)?.scrollTo({
      ...(row === undefined ? {} : { row }),
      ...(column === undefined ? {} : { column }),
    });
  } else if (step.do === "scrollBy") {
    handles.get(step.id)?.scrollBy({ row: step.row, column: step.column });
  } else if (step.do === "reveal") {
    handles.get(step.id)?.scrollIntoView({ block: step.block });
  } else if (step.do === "focus") {
    handles.get(step.id)?.focus();
  }
}

/** Opens `root` in an app of its own on a headless session. */
export async function openPage(engine: Engine, opening: Opening): Promise<PageSession> {
  const input = new engine.TestInputStream(opening.columns, opening.rows);
  const output = new engine.TestOutputStream(opening.columns, opening.rows);
  const page = engine.createPageSource();
  const handles = new Map<number, DirectHandle>();
  const hold = (id: number, handle: DirectHandle | null): void => {
    if (handle === null) handles.delete(id);
    else handles.set(id, handle);
  };
  let view: ConsoleAppView | null = null;
  let commit: NativeAppliedCommit | null = null;
  let frame: SytuiFrameAccessibility | null = null;
  let session: NativeSessionHandle | null = null;
  const selection = new engine.TextSelectionController({ active: true });
  const { startAt, odd = false } = opening;
  const elements = (root: Box) =>
    elementOf(root, { hold, odd, ...(startAt === undefined ? {} : { startAt }) });
  const assembly = engine.createDirectAppAssembly({
    app: engine.createAppServices({
      exit: () => undefined,
      started: () => app,
      notifications: () => ({ route: "auto", bell: true }),
      inline: new engine.InlineBridge(),
    }),
    scrollFeel: { notchRows: 1, animate: false },
  });
  await assembly.ready;
  assembly.render(elements(opening.root));
  const app: SytuiApp<null> = engine.createSourceApp({
    advanced: {
      nativeSession: engine.observedHeadlessNativeSession((opened) => {
        session = opened;
      }, opening.pictures),
      environment: TERMINAL,
      input,
      output,
    },
    actions: assembly.actionRegistry,
    source: assembly.source,
    styleEnvironment: { colorDepth: "truecolor", mouse: true },
    textSelection: selection,
    onFrameAccessibility: (shown) => {
      frame = shown;
    },
    console: {
      profile: (own) => {
        const profile = own ?? engine.resolveProfile(true, undefined);
        if (profile === null) throw new TypeError("profiling is on");
        return profile;
      },
      attach: (attached) => {
        view = attached;
        page.attach(attached);
      },
      started: (running) => page.started(running),
      committed: (applied) => {
        commit = applied;
        page.committed(applied);
      },
      resized: () => undefined,
      close: () => undefined,
    },
  });
  const running = app.run();
  running.catch(() => undefined);
  await Promise.race([app.start(), running]);
  await engine.settle(app);
  return {
    take: async (steps, root) => {
      const resized = steps.findLast((step) => step.do === "resize");
      for (const step of steps) scrollBy(step, handles);
      if (resized !== undefined) {
        const { columns, rows } = resized;
        Object.assign(input, { columns, rows });
        Object.assign(output, { columns, rows });
        output.emit("resize");
      }
      if (steps.some((step) => step.do === "page")) assembly.render(elements(root));
      const bytes = steps.map(bytesOf).join("");
      if (bytes !== "") input.feed(bytes);
      await app.invalidate();
      await engine.settle(app);
    },
    report: () =>
      reportOf({
        view,
        commit,
        frame,
        session,
        handles,
        page,
        screen: output.snapshot(),
        selected: selection.copy(),
      }),
    offsets: () =>
      new Map(
        [...handles].flatMap(([id, handle]) => {
          const offset = handle.getScroll()?.offset;
          return offset === undefined ? [] : [[id, offset] as const];
        }),
      ),
    close: async () => {
      assembly.unmount();
      await app.close();
      await running;
    },
  };
}
