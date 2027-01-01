import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeCommand } from "../../src/console/commands.ts";
import { connectTo, consolePlace } from "../../src/console/folder.ts";
import { consoleOutput } from "../../src/core/console-output.ts";
import type { AppConsole } from "../../src/console/port.ts";
import { openAppConsole } from "../../src/console/start.ts";
import { resolveProfile } from "../../src/profile/index.ts";
import type { NativeAppliedCommit } from "../../src/host/index.ts";
import {
  command,
  element,
  fakeClock,
  fakePage,
  fakeTiming,
  found,
  pipePlace,
  testPlace,
  type FakeClock,
  type TestPlace,
} from "./start-support.ts";
import { eventually } from "../support/eventually.ts";

const PASSWORD = "correct-horse";
/** The console of this process, which an open console reads. */
const printer = globalThis.console;
const COMMIT: NativeAppliedCommit = {
  transaction: "1",
  sessionGeneration: "1",
  sceneRevision: "1",
  rootEpoch: "1",
  columns: 80,
  rows: 24,
};

function fail(): never {
  throw new RangeError(PASSWORD);
}

describe("the console of an app", () => {
  let place: TestPlace;
  let clock: FakeClock;
  const consoles: (AppConsole | null)[] = [];

  beforeEach(() => {
    clock = fakeClock();
    place = testPlace(clock);
  });
  afterEach(() => {
    for (const one of consoles.splice(0)) one?.close();
    place.remove();
    vi.unstubAllEnvs();
  });

  async function open(...parts: Parameters<typeof openAppConsole>): Promise<AppConsole | null> {
    const opened = await openAppConsole(...parts);
    consoles.push(opened);
    return opened;
  }

  /** Opened in `place`, and there for viewers. */
  async function start(...parts: Parameters<typeof openAppConsole>): Promise<AppConsole | null> {
    const opened = await open(...parts);
    await found(place);
    return opened;
  }

  it("is one in a process, and another follows once it closed", async () => {
    const first = await start("first", { place, clock });

    const other = testPlace(clock);
    expect(await open("second", { place: other, clock })).toBeNull();
    other.remove();
    expect((await command(place, clock, "apps", "--json")).out).toContain('"app":"first"');

    first?.close();
    expect(await start("third", { place, clock })).not.toBeNull();
    first?.close();
    expect((await command(place, clock, "apps", "--json")).out).toContain('"app":"third"');
  });

  it("leaves the process as it was when it closes", async () => {
    const before = { ...printer };

    const opened = await open("orders", { place, clock });
    expect({ ...printer }).not.toEqual(before);
    opened?.close();
    expect({ ...printer }).toEqual(before);
    expect(consoleOutput.current).toBeNull();
  });

  // On Windows that is known only later: the test below has it.
  it.skipIf(process.platform === "win32")(
    "leaves the process as it was when its Unix folder is not its own",
    async () => {
      const before = { ...printer };

      expect(await open("orders", { place: place.ofAnother(), clock })).toBeNull();

      expect({ ...printer }).toEqual(before);
      expect(consoleOutput.current).toBeNull();
    },
  );

  it("is named after the folder of an app without a name, and cleaned", async () => {
    const first = await start(undefined, { place, clock });
    expect((await command(place, clock, "apps", "--json")).out).toContain('"app":"sytui"');
    first?.close();

    await start("a\u001b[2Jb", { place, clock });
    expect((await command(place, clock, "apps", "--json")).out).toContain('"app":"ab"');
  });

  it("gives away nothing a masked field holds, in no answer", async () => {
    // The field is filled by the first and by the last frame, and empty in between.
    let empty = 1;
    const app = await start("orders", {
      place,
      clock,
      page: fakePage({
        maskedValues: () => [PASSWORD].slice(empty),
        elements: () => [element({ redacted: true })],
        committed: () => {
          empty = 1 - empty;
        },
      }),
    });
    printer.log("typed", PASSWORD);
    app?.committed(COMMIT);
    app?.committed(COMMIT);
    printer.log("the field is empty now");
    clock.pass(1000);
    app?.committed(COMMIT);
    printer.log({ user: "jane", typed: PASSWORD });
    printer.error(new Error(`cannot log in with ${PASSWORD}`));
    consoleOutput.current?.written("stdout", ["correct-"]);
    consoleOutput.current?.written("stdout", ["horse\n"]);
    consoleOutput.current?.logged("warn", "sytui.test", { text: PASSWORD });
    clock.pass(1000);

    const answers = [
      await command(place, clock, "apps", "--json"),
      await command(place, clock, "console", "--json"),
      await command(place, clock, "console"),
      await command(place, clock, "inspect", "--json"),
      await command(place, clock, "inspect"),
      await command(place, clock, "screen", "--json"),
      await command(place, clock, "frames", "--json"),
    ];

    const text = JSON.stringify(answers);
    expect(text).toContain("jane");
    expect(text).toContain("cannot log in with");
    expect(text).not.toMatch(/correct-|horse/u);
  });

  // On Windows such a piece could block the process, and with it this test, for ever.
  it("goes on when a viewer sends a full piece of 64 KiB after its request", async () => {
    await start("orders", { place, clock });
    const viewer = await connectTo(place, process.pid, 2000);
    const request = { v: 1, kind: "console", follow: true, since: null, level: "trace" };
    viewer.write(`${JSON.stringify({ ...request, source: null, limit: 10 })}\n`);
    const answered = once(viewer, "data");
    viewer.resume();
    await answered;

    viewer.write("x".repeat(65_536));

    await eventually(() => expect(viewer.writableLength).toBe(0));
    expect((await command(place, clock, "apps")).exit).toBe(0);
    viewer.destroy();
  });

  it("never throws into the app, and warns once without the reason's text", async () => {
    const root = mkdtempSync(join(tmpdir(), "sytui-con-log-"));
    const file = join(root, "log.jsonl");
    vi.stubEnv("SYTUI_LOG", `warn,file=${file}`);
    const own = resolveProfile(true, undefined);
    try {
      const app = await open("orders", {
        place,
        clock,
        page: fakePage({ attach: fail, started: fail, committed: fail, maskedValues: fail }),
        timing: fakeTiming({ profile: fail, committed: fail, resized: fail, close: fail }),
      });

      expect(app?.profile(own)).toBe(own);
      expect(app?.profile(null)).toEqual(own);
      app?.committed(COMMIT);
      app?.resized(10, 10);
      printer.log("still prints");
      app?.close();

      const lines = readFileSync(file, "utf8").trimEnd().split("\n");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/sytui\.console\.failed.*RangeError/u);
      expect(lines[0]).not.toContain(PASSWORD);
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  it("keeps what is printed while Windows still has to tell about the folder", async () => {
    const windows = pipePlace(clock);
    const told = Promise.withResolvers<void>();
    windows.windows.wait = told.promise;
    await open("orders", { place: windows, clock });
    printer.log("early");
    clock.pass(1000);

    told.resolve();

    await eventually(async () => {
      expect((await command(windows, clock, "console")).out).toContain("early");
    });
    windows.remove();
  });

  it("ends by itself, and says why, when Windows refuses the folder later", async () => {
    const windows = pipePlace(clock);
    windows.windows.folder = ["owner S-1-5-21-9"];
    const root = mkdtempSync(join(tmpdir(), "sytui-con-log-"));
    vi.stubEnv("SYTUI_LOG", `warn,file=${join(root, "log.jsonl")}`);
    const before = { ...printer };

    const app = await open("orders", { place: windows, clock });
    expect(app).not.toBeNull();
    await eventually(() => expect({ ...printer }).toEqual(before));

    expect(consoleOutput.current).toBeNull();
    expect(readFileSync(join(root, "log.jsonl"), "utf8")).toMatch(
      /sytui\.console\.unavailable.*belongs to another user/u,
    );
    windows.remove();
    rmSync(root, { recursive: true });
  });

  it("keeps what masked fields hold at each frame, and nothing once it closed", async () => {
    const heard: string[] = [];
    const app = await open("orders", {
      place,
      // The log fails at its end, as it then has a timer to cancel.
      clock: { ...clock, after: () => ({ cancel: fail }) },
      page: fakePage({
        keepMasked: () => void heard.push("kept"),
        dropMasked: () => void heard.push("dropped"),
      }),
    });
    printer.log("waits to be read");
    app?.committed(COMMIT);
    app?.committed(COMMIT);

    app?.close();
    app?.committed(COMMIT);

    expect(heard).toEqual(["kept", "kept", "dropped"]);
  });

  it("hands frames and sizes to the parts that keep them", async () => {
    const heard: unknown[] = [];
    const app = await open("orders", {
      place,
      clock,
      page: fakePage({ committed: () => heard.push("page") }),
      timing: fakeTiming({
        committed: () => heard.push("timing"),
        resized: (...size) => heard.push(size),
        close: () => heard.push("closed"),
      }),
    });

    app?.committed(COMMIT);
    app?.resized(90, 30);
    app?.close();

    expect(heard).toEqual(["page", "timing", [90, 30], "closed"]);
  });
});

describe("a console on Windows without a folder for the user", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is refused by the app and by the commands, in words", async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    vi.stubEnv("LOCALAPPDATA", "");
    const root = mkdtempSync(join(tmpdir(), "sytui-con-log-"));
    vi.stubEnv("SYTUI_LOG", `warn,file=${join(root, "log.jsonl")}`);
    try {
      expect(await openAppConsole("orders")).toBeNull();
      expect(readFileSync(join(root, "log.jsonl"), "utf8")).toContain("LOCALAPPDATA is not set");

      let notes = "";
      const exit = await executeCommand("console", [], {
        write: () => Promise.resolve(),
        note: (text) => {
          notes += text;
        },
        colors: false,
        place: consolePlace,
        clock: fakeClock(),
        timeoutMs: 1000,
      });
      expect(exit).toBe(5);
      expect(notes).toContain("LOCALAPPDATA is not set");
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true });
    }
  });
});
