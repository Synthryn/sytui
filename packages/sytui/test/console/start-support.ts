import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeCommand } from "../../src/console/commands.ts";
import type { ConsoleCommand } from "../../src/console/commands-arguments.ts";
import {
  findApps,
  openEndpoint,
  type ConsoleEndpoint,
  type ConsolePlace,
  type UnixPlace,
} from "../../src/console/folder.ts";
import type { AskAccess } from "../../src/console/folder-access.ts";
import { PipePlace, type PipeSystem } from "../../src/console/folder-windows.ts";
import { lookAt } from "../../src/console/folder-shared.ts";
import type { ConsoleClock } from "../../src/console/log-clock.ts";
import type { ElementRecord } from "../../src/console/schema.ts";
import type { PageSource, TimingSource } from "../../src/console/sources.ts";
import { resolveProfile } from "../../src/profile/index.ts";
import { eventually } from "../support/eventually.ts";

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
export function scratchPlace(): UnixPlace & Scratch {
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
    keepMasked: () => undefined,
    dropMasked: () => undefined,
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
export async function startApp(
  place: ConsolePlace,
  pid: number,
  app: string,
  welcome: (viewer: Socket) => void,
): Promise<ConsoleEndpoint> {
  const endpoint = await openEndpoint(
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
  await endpoint.ready;
  return endpoint;
}

const ME = "S-1-5-21-1111-2222-3333-1001";
const PRIVATE = [
  `owner ${ME}`,
  ...[ME, "S-1-5-18", "S-1-5-32-544"].map((sid) => `allow ${sid} 2032127 here`),
];

export interface FakeWindows {
  /** What the answer says of the folder above, the folder and each file. */
  above: readonly string[];
  folder: readonly string[];
  file: (pid: number) => readonly string[];
  /** When the process with this number started; null where there is none. */
  started: (pid: number) => string | null;
  asked: number;
  stopped: number;
  /** Given, each answer waits for it. */
  wait: Promise<void> | null;
  /** All of every pipe is taken: a connection waits, and does not close when it is destroyed. */
  busy: boolean;
  /** How often a viewer went to a pipe. */
  dialed: number;
  /** Called when an app is about to listen: its file is there, and empty. */
  listening: () => void;
}

/** Where an app under test is found on this system; on Windows without asking PowerShell. */
export function testPlace(clock: ConsoleClock): TestPlace {
  return process.platform === "win32" ? pipePlace(clock) : scratchPlace();
}

/** Waits until viewers can find an app: over a pipe its own start does not wait for that. */
export async function found(place: ConsolePlace): Promise<void> {
  await eventually(async () => {
    if ((await findApps(place)).length === 0) throw new Error("no app is found");
  });
}

/** A place as on Windows with this for PowerShell and, on other systems, Unix sockets for pipes. */
export function pipePlace(
  clock: ConsoleClock,
): PipePlace & Scratch & { readonly windows: FakeWindows } {
  const root = mkdtempSync(join(tmpdir(), "sytui-con-"));
  const windows: FakeWindows = {
    above: PRIVATE,
    folder: PRIVATE,
    file: () => PRIVATE,
    started: (pid) => `1337${pid}`,
    asked: 0,
    stopped: 0,
    wait: null,
    busy: false,
    dialed: 0,
    listening: () => undefined,
  };
  const ask: AskAccess = (folder, newPid) => {
    windows.asked += 1;
    const stopped = Promise.withResolvers<never>();
    stopped.promise.catch(() => undefined);
    const answer = async (): Promise<string> => {
      if (windows.wait !== null) await Promise.race([windows.wait, stopped.promise]);
      if (newPid !== null) {
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, `${newPid}.json`), "", { flag: "wx" });
      }
      const pids = readdirSync(folder)
        .filter((name) => /^\d+\.json$/u.test(name))
        .map((name) => Number.parseInt(name, 10))
        .filter((pid) => newPid === null || pid === newPid);
      const files = pids.flatMap((pid) => {
        const started = windows.started(pid);
        return [
          `file ${pid}`,
          ...windows.file(pid),
          ...(started === null ? [] : [`process ${started}`]),
        ];
      });
      return [
        `me ${ME}`,
        "drive 3",
        "above 1",
        ...windows.above,
        "folder",
        ...windows.folder,
        ...files,
        "end",
        "",
      ].join("\r\n");
    };
    return {
      answer: answer(),
      stop: () => {
        windows.stopped += 1;
        stopped.reject(new Error("stopped"));
      },
      unref: () => undefined,
    };
  };
  const sockets: Partial<PipeSystem> = {
    address: (pipe) => {
      windows.listening();
      return socketOf(root, pipe);
    },
    dial: (pipe) => {
      windows.dialed += 1;
      if (!windows.busy) return connect({ path: socketOf(root, pipe) });
      const waiting = new Socket();
      waiting.destroy = () => waiting;
      return waiting;
    },
  };
  const place = new PipePlace(join(root, "sytui", "console"), {
    ask,
    clock,
    ...(process.platform === "win32" ? {} : sockets),
  });
  return Object.assign(place, {
    windows,
    ofAnother: () => {
      windows.folder = ["owner S-1-5-21-9"];
      return place;
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
  });
}

/** The socket that stands for a pipe: a Unix path holds about a hundred characters. */
export function socketOf(root: string, pipe: string): string {
  return join(root, pipe.slice(-12));
}

/** A new address to listen at: a socket in `root`, or a pipe on Windows. */
export function localAddress(root: string): string {
  const name = randomUUID().slice(0, 13);
  return process.platform === "win32" ? `\\\\.\\pipe\\sytui-test-${name}` : join(root, name);
}
