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
import type { AppConsole } from "../../src/console/port.ts";
import { openAppConsole } from "../../src/console/start.ts";
import { eventually } from "../support/eventually.ts";
import {
  command,
  fakeClock,
  startApp,
  scratchPlace,
  type CommandResult,
  type FakeClock,
  type TestPlace,
} from "./start-support.ts";

/** The console of this process, which the app under test reads. */
const printer = globalThis.console;

describe.skipIf(process.platform === "win32")("the commands that read a running app", () => {
  let place: TestPlace;
  let clock: FakeClock;
  let app: AppConsole | null;
  const others: ConsoleEndpoint[] = [];
  let files: string;

  beforeEach(async () => {
    clock = fakeClock();
    place = scratchPlace();
    files = mkdtempSync(join(tmpdir(), "sytui-con-out-"));
    app = await openAppConsole("orders", { place, clock });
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

  it.each(["apps", "console"] as const)("end with 3 when no app runs: %s", async (name) => {
    app?.close();

    const { exit, out, notes } = await run(name);

    expect([exit, out]).toEqual([3, ""]);
    expect(notes).toContain("SYTUI_CONSOLE=1");
  });

  it("end with 4 and a list when several apps run, and take the one that is named", async () => {
    await addApp("billing");

    const several = await run("console");
    expect([several.exit, several.out]).toEqual([4, ""]);
    expect(several.notes).toMatch(
      /--app[\s\S]*billing[\s\S]*orders|--app[\s\S]*orders[\s\S]*billing/u,
    );

    expect((await run("console", "--app", "orders")).exit).toBe(0);
    expect((await run("console", "--app", String(process.pid))).exit).toBe(0);
    expect((await run("console", "--app", "other")).exit).toBe(3);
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
    ["apps", "--app", "1"],
  ] as const)("end with 2 and the usage for a wrong flag: %s %s %s", async (...typed) => {
    const [name, ...flags] = typed;
    const { exit, out, notes } = await run(name, ...flags);

    expect([exit, out]).toEqual([2, ""]);
    expect(notes).toContain(`usage: sytui ${name}`);
  });

  it("explain themselves, and what stays of a password", async () => {
    app?.close();
    for (const name of ["apps", "console"] as const) {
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
