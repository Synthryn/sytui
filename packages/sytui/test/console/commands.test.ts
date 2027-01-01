import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeCommand } from "../../src/console/commands.ts";
import { readRecord } from "../../src/console/client-records.ts";
import { HELP, type ConsoleCommand } from "../../src/console/commands-arguments.ts";
import type { ConsoleEndpoint } from "../../src/console/folder.ts";
import type { ElementQuery, FramesQuery } from "../../src/console/schema.ts";
import type { AppConsole } from "../../src/console/port.ts";
import { openAppConsole } from "../../src/console/start.ts";
import { eventually } from "../support/eventually.ts";
import {
  command,
  element,
  fakeClock,
  fakePage,
  fakeTiming,
  found,
  startApp,
  testPlace,
  type CommandResult,
  type FakeClock,
  type TestPlace,
} from "./start-support.ts";

/** The console of this process, which the app under test reads. */
const printer = globalThis.console;
const TIME = "2027-01-01T10:00:00.000Z";

describe("the commands that read a running app", () => {
  let place: TestPlace;
  let clock: FakeClock;
  let app: AppConsole | null;
  const asked: (ElementQuery | FramesQuery)[] = [];
  const others: ConsoleEndpoint[] = [];
  let files: string;

  beforeEach(async () => {
    clock = fakeClock();
    place = testPlace(clock);
    files = mkdtempSync(join(tmpdir(), "sytui-con-out-"));
    asked.length = 0;
    app = await openAppConsole("orders", {
      place,
      clock,
      page: fakePage({
        elements: (query) => {
          asked.push(query);
          return query.testId === "none"
            ? []
            : [
                element({ id: "e1", role: "main", name: "Orders" }),
                element({
                  id: "e12",
                  parent: "e1",
                  tag: "input",
                  role: "textbox",
                  name: "Password\nagain",
                  testId: "password",
                  redacted: true,
                  focused: true,
                  box: { column: 2, row: 3, width: 20, height: 1 },
                  state: { checked: null, disabled: true, expanded: null, selected: null },
                  styles: query.styles
                    ? [
                        {
                          property: "color",
                          value: "#ff0000",
                          computed: null,
                          from: "text-red-500",
                        },
                      ]
                    : null,
                }),
              ];
        },
      }),
      timing: fakeTiming({
        read: (query) => {
          asked.push(query);
          return [
            {
              v: 1,
              type: "frame",
              frame: 7,
              time: TIME,
              cause: "key",
              target: { id: "14", name: "Pay" },
              totalMs: 4.25,
              jsMs: 1,
              nativeMs: null,
              ops: 3,
              outputBytes: 120,
              columns: 80,
              rows: 24,
            },
            { v: 1, type: "resize", heard: TIME, columns: 90, rows: 30, drawnFrame: null },
            {
              v: 1,
              type: "input",
              time: TIME,
              waitingBytes: 3,
              waitingEvents: null,
              oldestMs: 12,
              held: true,
            },
          ];
        },
      }),
    });
    await found(place);
  });
  afterEach(() => {
    app?.close();
    for (const other of others.splice(0)) other.close();
    place.remove();
    rmSync(files, { recursive: true });
  });

  const run = (name: ConsoleCommand, ...flags: string[]): Promise<CommandResult> =>
    command(place, clock, name, ...flags);

  async function messages(...flags: readonly string[]): Promise<string[]> {
    const { out } = await run("console", "--json", ...flags);
    const records = out.split("\n").slice(0, -1).map(readRecord);
    return records.filter((record) => record.type === "console").map(({ message }) => message);
  }

  /** Another living app in the same folder. */
  async function addApp(name: string): Promise<void> {
    others.push(await startApp(place, process.ppid, name, (viewer) => viewer.destroy()));
  }

  it("list the running apps", async () => {
    const table = await run("apps");
    const json = await run("apps", "--json");

    expect(table.exit).toBe(0);
    expect(table.out.split("\n")[1]).toMatch(new RegExp(`^${process.pid} +orders +`, "u"));
    expect(JSON.parse(json.out)).toMatchObject({
      v: 1,
      type: "app",
      app: "orders",
      pid: process.pid,
    });
  });

  it.each(["apps", "console", "inspect", "screen", "frames"] as const)(
    "end with 3 when no app runs: %s",
    async (name) => {
      app?.close();

      const { exit, out, notes } = await run(name);

      expect([exit, out]).toEqual([3, ""]);
      expect(notes).toContain("SYTUI_CONSOLE=1");
    },
  );

  it("end with 4 and a list when several apps run, and take the one that is named", async () => {
    await addApp("billing");

    const several = await run("screen");
    expect([several.exit, several.out]).toEqual([4, ""]);
    expect(several.notes).toMatch(
      /--app[\s\S]*billing[\s\S]*orders|--app[\s\S]*orders[\s\S]*billing/u,
    );

    expect((await run("frames", "--app", "orders")).exit).toBe(0);
    expect((await run("frames", "--app", String(process.pid))).exit).toBe(0);
    expect((await run("frames", "--app", "other")).exit).toBe(3);
  });

  it("end with 5 when the folder is not safe", async () => {
    const { exit, notes } = await command(place.ofAnother(), clock, "console");

    expect(exit).toBe(5);
    expect(notes).toContain("belongs to another user");
  });

  it.each([
    ["console", "--bogus"],
    ["console", "extra"],
    ["console", "--level", "loud"],
    ["console", "--source", "file"],
    ["console", "--limit", "0"],
    ["console", "--limit", "2001"],
    ["console", "--limit", "ten"],
    ["console", "--since", "yesterday"],
    ["inspect", "--id", "a", "--role", "b"],
    ["inspect", "--name", "a"],
    ["inspect", "--at", "4"],
    ["inspect", "--role"],
    ["screen", "--force"],
    ["screen", "--follow"],
    ["frames", "--limit", "121"],
    ["apps", "--app", "1"],
  ] as const)("end with 2 and the usage for a wrong flag: %s %s %s", async (...typed) => {
    const [name, ...flags] = typed;
    const { exit, out, notes } = await run(name, ...flags);

    expect([exit, out]).toEqual([2, ""]);
    expect(notes).toContain(`usage: sytui ${name}`);
  });

  it("end with 2 when a selector is longer than a request may be", async () => {
    const { exit, notes } = await run("inspect", "--text", "é".repeat(3000));

    expect(exit).toBe(2);
    expect(notes).toContain("4096");
  });

  it("explain themselves, and what stays of a password", async () => {
    app?.close();
    for (const name of ["apps", "console", "inspect", "screen", "frames"] as const) {
      expect(await run(name, "--help")).toEqual({ exit: 0, out: HELP[name], notes: "" });
    }
    expect(HELP.console).toContain("earlier, shortened or changed copy stays");
  });

  describe("console", () => {
    it("prints a line per record, and no line of an app's own making", async () => {
      printer.log("two\nlines");
      printer.error("broken");
      clock.pass(1000);

      const { exit, out } = await run("console", "--source", "app");

      expect(exit).toBe(0);
      const lines = out.split("\n");
      expect(lines[0]).toMatch(/^\d\d:\d\d:\d\d\.\d{3}  info   app     two$/u);
      expect(lines[1]).toMatch(/^ +lines$/u);
      expect(lines[2]).toMatch(/error  app     broken$/u);
      expect(lines[3]).toMatch(/^ +at .*commands\.test\.ts/u);
    });

    it("filters by time, level, source and number", async () => {
      printer.log("old");
      clock.pass(60_000);
      printer.log("info");
      printer.warn("warning");
      printer.error("error");
      clock.pass(1000);

      expect(await messages()).toEqual(["old", "info", "warning", "error"]);
      expect(await messages("--since", "10s")).toEqual(["info", "warning", "error"]);
      expect(await messages("--since", "2027-01-01T10:00:30Z")).toHaveLength(3);
      expect(await messages("--level", "warn")).toEqual(["warning", "error"]);
      expect(await messages("--limit", "1")).toEqual(["error"]);
      expect(await messages("--source", "stderr")).toEqual([]);
    });

    it("is no failure when nothing was printed", async () => {
      expect(await run("console")).toEqual({
        exit: 0,
        out: "",
        notes: "sytui console: nothing printed yet\n",
      });
    });

    it("follows until the app ends", async () => {
      printer.warn("earlier");
      clock.pass(1000);
      let out = "";
      const ended = executeCommand("console", ["--follow"], {
        write: (text) => {
          out += text;
          return Promise.resolve();
        },
        note: () => undefined,
        colors: true,
        place: () => place,
        clock,
        timeoutMs: 2000,
      });
      const printed = async (text: string): Promise<void> => {
        await eventually(() => {
          printer.warn(text);
          clock.pass(200);
          expect(out).toContain(text);
        });
      };

      // Time stands still until the app has answered: it is given two seconds for that.
      await eventually(() => expect(out).toContain("earlier"));
      await printed("first");
      await printed("second");
      printer.warn("last words");
      app?.close();

      expect(await ended).toBe(0);
      expect(out).toContain("\u001b[33mlast words\u001b[0m");
    });
  });

  describe("inspect", () => {
    it("prints one aligned line per element", async () => {
      const { exit, out } = await run("inspect", "--styles");

      expect(exit).toBe(0);
      expect(out.split("\n")).toEqual([
        "ID   ELEMENT  NAME            TESTID    BOX       STATE",
        "e1   main     Orders                    0,0 5x1",
        "e12  textbox  Password again  password  2,3 20x1  focused, value withheld, disabled",
        "    color: #ff0000  from text-red-500",
        "",
      ]);
    });

    it("asks for what the flags say", async () => {
      await run("inspect", "--role", "textbox", "--name=Password", "--limit", "3");
      await run("inspect", "--at", "4,2", "--styles");

      const none = { id: null, testId: null, role: null, name: null, text: null, at: null };
      expect(asked).toEqual([
        {
          v: 1,
          kind: "elements",
          ...none,
          role: "textbox",
          name: "Password",
          styles: false,
          limit: 3,
        },
        { v: 1, kind: "elements", ...none, at: { column: 4, row: 2 }, styles: true, limit: 500 },
      ]);
    });

    it("ends with 1 when nothing matches", async () => {
      expect(await run("inspect", "--testid", "none")).toMatchObject({ exit: 1, out: "" });
    });

    it("says when there may be more", async () => {
      expect((await run("inspect", "--limit", "2")).notes).toContain("only the first 2 elements");
      expect((await run("inspect", "--limit", "3")).notes).toBe("");
    });
  });

  it("print frames, resizes and waiting input", async () => {
    const { exit, out } = await run("frames", "--limit", "5");

    expect(exit).toBe(0);
    expect(asked).toEqual([{ v: 1, kind: "frames", limit: 5 }]);
    const [head = "", frame = "", resize = "", input = ""] = out.split("\n");
    expect(head).toMatch(/^FRAME +TIME +CAUSE +TOTAL MS/u);
    expect(frame).toMatch(/^7 +\S+ +key +4\.3 +1\.0 +- +3 +120 +80x24 +Pay \(id 14\)$/u);
    expect(resize).toMatch(/^resize +\S+ +90x30 +not drawn yet$/u);
    expect(input).toBe(
      "Input waiting: at least 3 bytes not read (SyTUI stopped reading until the app catches up; the terminal may hold more), unhandled events not known, oldest 0.0 s",
    );
  });

  // `start-windows.test.ts` has the same without a shell.
  it.skipIf(process.platform === "win32")(
    "end quietly when `head` in a Unix shell has enough",
    async () => {
      const preload = join(files, "folder.mjs");
      const folder = new URL("../../src/console/folder.ts", import.meta.url).href;
      writeFileSync(
        preload,
        `import { consoleFolder } from ${JSON.stringify(folder)};\n` +
          `consoleFolder.current = ${JSON.stringify(place.folder)};\n`,
      );
      const shell = spawn("sh", [
        "-c",
        '("$0" "$@"; echo "exit $?" >&2) | head -1',
        process.execPath,
        "--import",
        import.meta.resolve("tsx"),
        "--import",
        preload,
        fileURLToPath(new URL("../../src/cli.ts", import.meta.url)),
        "console",
        "--follow",
      ]);
      let out = "";
      let notes = "";
      shell.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
      shell.stderr.setEncoding("utf8").on("data", (chunk: string) => (notes += chunk));
      const ended = once(shell, "close");

      await eventually(() => {
        printer.log("again");
        clock.pass(200);
        expect(notes).toContain("exit");
      });
      await ended;

      expect(out).toMatch(/^\S+ +info +app +again\n$/u);
      expect(notes).toBe("exit 0\n");
    },
  );
});
