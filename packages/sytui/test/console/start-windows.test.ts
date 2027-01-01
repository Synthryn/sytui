import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askWindows, privateFiles } from "../../src/console/folder-access.ts";
import { consoleFolder, consolePlace, findApps } from "../../src/console/folder.ts";
import { fields, text } from "../../src/console/log-fields.ts";
import { REAL_CLOCK } from "../../src/console/log-clock.ts";
import type { AppConsole } from "../../src/console/port.ts";
import { openAppConsole } from "../../src/console/start.ts";
import { eventually } from "../support/eventually.ts";
import { command } from "./start-support.ts";

const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
const CHILD = fileURLToPath(new URL("./start-windows-child.ts", import.meta.url));
/** The console of this process, which the app under test reads. */
const printer = globalThis.console;

/** Tells in the output of the run how long Windows takes. */
function report(what: string, since: number): void {
  process.stderr.write(`[windows console] ${what}: ${Math.round(performance.now() - since)} ms\n`);
}

function openToEveryone(path: string): void {
  const icacls = win32.join(process.env["SystemRoot"] ?? "", "System32", "icacls.exe");
  expect(spawnSync(icacls, [path, "/grant", "*S-1-1-0:R"]).status).toBe(0);
}

// The real access lists and pipes. What needs neither is in `folder-windows.test.ts`.
describe.skipIf(process.platform !== "win32")("the console of an app on Windows", () => {
  let root: string;
  let folder: string;
  let app: AppConsole | null;
  const children: ChildProcess[] = [];
  const servers: Server[] = [];

  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), "sytui-con-")));
    folder = join(root, "sytui", "console");
    consoleFolder.current = folder;
    app = null;
  });
  afterEach(async () => {
    app?.close();
    consoleFolder.current = null;
    vi.unstubAllEnvs();
    for (const server of servers.splice(0)) server.close();
    for (const child of children.splice(0)) {
      const ended = once(child, "close");
      if (child.kill("SIGKILL")) await ended;
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const own = (pid = process.pid): string => join(folder, `${pid}.json`);

  /** Opens the console and waits until its file is written. */
  async function open(): Promise<void> {
    const since = performance.now();
    app = await openAppConsole("orders");
    report("the app goes on after", since);
    await eventually(() => expect(readFileSync(own(), "utf8")).toContain("secret"));
    report("viewers can come after", since);
  }

  function start(mode: string): ChildProcess {
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), CHILD], {
      env: { ...process.env, FOLDER: folder, MODE: mode },
      stdio: ["ignore", "pipe", "inherit"],
    });
    children.push(child);
    return child;
  }

  it("is read over its pipe, also when the answer is long", async () => {
    await open();
    printer.log("from the app");
    for (let index = 0; index < 400; index += 1) printer.log(`${index} ${"long ".repeat(400)}`);

    const since = performance.now();
    const apps = await command(consolePlace(), REAL_CLOCK, "apps", "--json");
    report("sytui apps takes", since);
    const printed = await command(
      consolePlace(),
      REAL_CLOCK,
      "console",
      "--json",
      "--limit",
      "500",
    );

    expect([apps.exit, apps.notes]).toEqual([0, ""]);
    expect(JSON.parse(apps.out)).toMatchObject({ app: "orders", pid: process.pid });
    expect([printed.exit, printed.notes]).toEqual([0, ""]);
    expect(printed.out).toContain('"message":"from the app"');
    expect(printed.out).toContain('"message":"399 long');

    app?.close();
    expect(readdirSync(folder)).toEqual([]);
    expect((await command(consolePlace(), REAL_CLOCK, "apps")).exit).toBe(3);
  });

  it("is followed from a command line, which ends well when its reader has enough", async () => {
    await open();
    const cli = spawn(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), CLI, "console", "--follow"],
      { env: { ...process.env, LOCALAPPDATA: root }, stdio: ["ignore", "pipe", "pipe"] },
    );
    children.push(cli);
    let out = "";
    let notes = "";
    cli.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    cli.stderr.setEncoding("utf8").on("data", (chunk: string) => (notes += chunk));
    printer.log("from the app");

    await eventually(() => expect(out).toContain("from the app"));
    cli.stdout.destroy();

    await eventually(() => {
      printer.log("more");
      expect(cli.exitCode).not.toBeNull();
    });
    expect([cli.exitCode, notes]).toEqual([0, ""]);
  });

  it("owns its folder and its file, alone", async () => {
    await open();
    const since = performance.now();
    const answer = await askWindows(folder, null).answer;
    report("one question to Windows takes", since);

    expect([...privateFiles(answer, folder)]).toEqual([
      [process.pid, expect.stringMatching(/^\d{18}$/u)],
    ]);
    // Without anything from the folder above, and with the user as the owner in any shell.
    const me = text(/^me (\S+)/u.exec(answer)?.[1]);
    const lists = answer.split(/^(?:folder|file \d+)\r\n/mu).slice(1);
    expect(lists).toHaveLength(2);
    for (const list of lists) {
      expect(list).toContain(`owner ${me}`);
      expect(list.match(/^allow /gmu)).toHaveLength(3);
    }
  });

  it("is refused once others can read the folder, by both sides", async () => {
    await open();
    openToEveryone(folder);

    const read = await command(consolePlace(), REAL_CLOCK, "console");
    expect(read.exit).toBe(5);
    expect(read.notes).toContain("other users have rights");

    app?.close();
    const before = { ...printer };
    app = await openAppConsole("orders");
    await eventually(() => expect({ ...printer }).toEqual(before));
    expect(readdirSync(folder)).toEqual([]);
  });

  it("is not shown once others can read its file", async () => {
    await open();
    openToEveryone(own());

    expect(await findApps(consolePlace())).toEqual([]);
  });

  it("is refused when the folder is a junction", async () => {
    await open();
    const link = join(root, "sytui", "link");
    symlinkSync(folder, link, "junction");
    consoleFolder.current = link;

    await expect(findApps(consolePlace())).rejects.toThrow("is a link");
  });

  it.each([
    ["the folder", (): string => folder],
    ["the folder above", (): string => dirname(folder)],
  ])("makes nothing where %s is a junction", async (_what, at) => {
    const real = join(root, "real");
    mkdirSync(real);
    mkdirSync(dirname(at()), { recursive: true });
    symlinkSync(real, at(), "junction");
    const before = { ...printer };

    app = await openAppConsole("orders");
    await eventually(() => expect({ ...printer }).toEqual(before));
    expect(readdirSync(real)).toEqual([]);

    // The link can also come after the app has looked.
    await expect(askWindows(folder, process.pid).answer).rejects.toThrow("PowerShell ended with 1");
    expect(readdirSync(real)).toEqual([]);
  });

  it("is refused where the folder leads to a share", () => {
    const link = join(root, "link");
    symlinkSync(root.replace(/^([a-z]):/iu, String.raw`\\localhost\$1$$`), link, "dir");
    consoleFolder.current = null;
    vi.stubEnv("LOCALAPPDATA", link);

    expect(() => consolePlace()).toThrow("is not used");
  });

  it("leaves nothing that is trusted when its process is killed", async () => {
    const child = start("stay");
    await once(child, "spawn");
    const pid = Number(child.pid);
    await eventually(() => expect(readFileSync(own(pid), "utf8")).toContain("secret"));
    expect((await findApps(consolePlace())).map(({ app: name }) => name)).toEqual(["child"]);
    const { pipe } = fields(JSON.parse(readFileSync(own(pid), "utf8")));

    const ended = once(child, "close");
    child.kill("SIGKILL");
    await ended;
    let connected = 0;
    const squatter = createServer((socket) => {
      connected += 1;
      socket.destroy();
    });
    servers.push(squatter);
    squatter.listen(text(pipe));
    await once(squatter, "listening");

    expect(await findApps(consolePlace())).toEqual([]);
    expect(readdirSync(folder)).toEqual([]);
    expect(connected).toBe(0);
  });

  it("lets its app end while Windows has not answered yet", async () => {
    const since = performance.now();
    const child = start("leave");
    await once(child, "close");
    report("an app that ends at once is gone after", since);

    expect(child.exitCode).toBe(0);
  });
});
