import { mkdtempSync, rmSync } from "node:fs";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeCommand } from "../../src/console/commands.ts";
import type { ConsoleCommand } from "../../src/console/commands-arguments.ts";
import { openEndpoint, type ConsoleEndpoint, type ConsolePlace } from "../../src/console/folder.ts";
import { lookAt } from "../../src/console/folder-shared.ts";
import type { ConsoleClock } from "../../src/console/log-clock.ts";
import type { ElementRecord } from "../../src/console/schema.ts";
import type { PageSource, TimingSource } from "../../src/console/sources.ts";
import { resolveProfile } from "../../src/profile/index.ts";

export interface FakeClock extends ConsoleClock {
  pass(ms: number): void;
}

export function fakeClock(start = "2027-01-01T10:00:00.000Z"): FakeClock {
  let now = Date.parse(start);
  const timers = new Set<{ readonly due: number; readonly run: () => void }>();
  return {
    now: () => new Date(now),
    after: (ms, run) => {
      const timer = { due: now + ms, run };
      timers.add(timer);
      return { cancel: () => void timers.delete(timer) };
    },
    pass: (ms) => {
      const end = now + ms;
      for (;;) {
        const next = [...timers]
          .filter((timer) => timer.due <= end)
          .toSorted((first, second) => first.due - second.due)[0];
        if (next === undefined) break;
        timers.delete(next);
        now = Math.max(now, next.due);
        next.run();
      }
      now = end;
    },
  };
}

interface Scratch {
  /** The same place as it looks when its folder belongs to somebody else. */
  readonly ofAnother: () => ConsolePlace;
  readonly remove: () => void;
}

export type TestPlace = ConsolePlace & Scratch;

/** A folder for the endpoints of a test, never the user's own. */
export function scratchPlace(): TestPlace {
  const root = mkdtempSync(join(tmpdir(), "sytui-con-"));
  const place = { folder: join(root, "apps"), uid: process.getuid?.() ?? 0, look: lookAt };
  return {
    ...place,
    ofAnother: () => ({ ...place, uid: place.uid + 1 }),
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

export function element(fields: Partial<ElementRecord> = {}): ElementRecord {
  return {
    v: 1,
    type: "element",
    frame: "1",
    id: "e1",
    parent: null,
    tag: "div",
    component: "App",
    testId: null,
    role: null,
    name: null,
    text: null,
    value: null,
    redacted: false,
    state: null,
    focused: false,
    box: { column: 0, row: 0, width: 5, height: 1 },
    shown: null,
    pixels: null,
    visibility: "visible",
    clippedBy: null,
    scroll: null,
    pointer: null,
    styles: null,
    classes: null,
    ...fields,
  };
}

export function fakePage(parts: Partial<PageSource> = {}): PageSource {
  return {
    attach: () => undefined,
    started: () => undefined,
    committed: () => undefined,
    surface: () => ({ columns: 80, rows: 24, route: "cell", cellPixels: null }),
    elements: () => [],
    screen: () => null,
    maskedValues: () => [],
    ...parts,
  };
}

export function fakeTiming(parts: Partial<TimingSource> = {}): TimingSource {
  const profile = resolveProfile(true, undefined);
  if (profile === null) throw new TypeError("profiling is on");
  return {
    profile: (own) => own ?? profile,
    attach: () => undefined,
    committed: () => undefined,
    resized: () => undefined,
    read: () => [],
    close: () => undefined,
    ...parts,
  };
}

export interface CommandResult {
  readonly exit: number;
  readonly out: string;
  readonly notes: string;
}

/** Runs a command as a user would, on the apps in `place`. */
export async function command(
  place: ConsolePlace,
  clock: ConsoleClock,
  name: ConsoleCommand,
  ...arguments_: string[]
): Promise<CommandResult> {
  let out = "";
  let notes = "";
  const exit = await executeCommand(name, arguments_, {
    write: (text) => {
      out += text;
      return Promise.resolve();
    },
    note: (text) => {
      notes += text;
    },
    colors: false,
    place: () => place,
    clock,
    timeoutMs: 2000,
  });
  return { exit, out, notes };
}

/** An app of this process number, which does with its viewers what the test says. */
export function startApp(
  place: ConsolePlace,
  pid: number,
  app: string,
  welcome: (viewer: Socket) => void,
): Promise<ConsoleEndpoint> {
  return openEndpoint(
    place,
    {
      v: 1,
      type: "app",
      app,
      pid,
      folder: "/srv/orders",
      command: "node app.js",
      started: "2027-01-01T10:00:00.000Z",
    },
    welcome,
  );
}
