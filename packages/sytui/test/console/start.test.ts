import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  scratchPlace,
  type FakeClock,
  type TestPlace,
} from "./start-support.ts";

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

describe.skipIf(process.platform === "win32")("the console of an app", () => {
  let place: TestPlace;
  let clock: FakeClock;
  const consoles: (AppConsole | null)[] = [];

  beforeEach(() => {
    clock = fakeClock();
    place = scratchPlace();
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

  it("is one in a process, and another follows once it closed", async () => {
    const first = await open("first", { place, clock });

    const other = scratchPlace();
    expect(await open("second", { place: other, clock })).toBeNull();
    other.remove();
    expect((await command(place, clock, "apps", "--json")).out).toContain('"app":"first"');

    first?.close();
    expect(await open("third", { place, clock })).not.toBeNull();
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

  it("leaves the process as it was when its folder is not its own", async () => {
    const before = { ...printer };

    expect(await open("orders", { place: place.ofAnother(), clock })).toBeNull();

    expect({ ...printer }).toEqual(before);
    expect(consoleOutput.current).toBeNull();
  });

  it("is named after the folder of an app without a name, and cleaned", async () => {
    const first = await open(undefined, { place, clock });
    expect((await command(place, clock, "apps", "--json")).out).toContain('"app":"sytui"');
    first?.close();

    await open("a\u001b[2Jb", { place, clock });
    expect((await command(place, clock, "apps", "--json")).out).toContain('"app":"ab"');
  });

  it("gives away nothing a masked field holds, in no answer", async () => {
    // The field is filled by the first and by the last frame, and empty in between.
    let empty = 1;
    const app = await open("orders", {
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
