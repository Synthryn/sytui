import { spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  consolePlace,
  findApps,
  openEndpoint,
  connectTo,
  type ConsoleEndpoint,
} from "../../src/console/folder.ts";
import { fields, text } from "../../src/console/log-fields.ts";
import type { AppRecord } from "../../src/console/schema.ts";
import { eventually } from "../support/eventually.ts";
import { command, fakeClock, pipePlace, socketOf, type FakeClock } from "./start-support.ts";

const APP: AppRecord = {
  v: 1,
  type: "app",
  app: "orders",
  pid: process.pid,
  folder: "C:\\orders",
  command: "node app.js",
  started: "2027-01-01T10:00:00.000Z",
};
const EVERYONE = "allow S-1-1-0 1179785 here";

// With Unix sockets for pipes and a made-up answer for the access list; `start-windows.test.ts` has
// the real ones.
describe.skipIf(process.platform === "win32")("pipes, played by Unix sockets", () => {
  let clock: FakeClock;
  let place: ReturnType<typeof pipePlace>;
  let heard: string;
  const endpoints: ConsoleEndpoint[] = [];
  const servers: Server[] = [];
  const sockets: Socket[] = [];

  beforeEach(() => {
    clock = fakeClock();
    place = pipePlace(clock);
    heard = "";
  });
  afterEach(() => {
    for (const endpoint of endpoints.splice(0)) endpoint.close();
    for (const server of servers.splice(0)) server.close();
    for (const socket of sockets.splice(0)) socket.destroy();
    place.remove();
  });

  async function open(): Promise<ConsoleEndpoint> {
    const endpoint = await openEndpoint(place, APP, (viewer) => {
      sockets.push(viewer);
      viewer.on("data", (chunk: Buffer) => {
        heard += chunk.toString("utf8");
      });
    });
    endpoints.push(endpoint);
    return endpoint;
  }

  const path = (pid = process.pid): string => join(place.folder, `${pid}.json`);
  const root = (): string => dirname(dirname(place.folder));

  function file(): { readonly pipe: string; readonly secret: string } {
    const { pipe, secret } = fields(JSON.parse(readFileSync(path(), "utf8")));
    return { pipe: text(pipe), secret: text(secret) };
  }

  /** Listens where the app listened, as anybody can once it has gone. */
  async function squat(pipe: string): Promise<{ readonly lines: string[]; count: () => number }> {
    const lines: string[] = [];
    let count = 0;
    const server = createServer((socket) => {
      count += 1;
      sockets.push(socket);
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => {
        lines.push(chunk.toString("utf8"));
        socket.write(`${"n".repeat(43)} ${"m".repeat(43)}\n`);
      });
    });
    servers.push(server);
    server.listen(socketOf(root(), pipe));
    await once(server, "listening");
    return { lines, count: () => count };
  }

  it("are found and reached, and leave nothing", async () => {
    await (
      await open()
    ).ready;

    expect(await findApps(place)).toEqual([APP]);
    const socket = await connectTo(place, process.pid, 2000);
    sockets.push(socket);
    socket.write("request");
    await eventually(() => expect(heard).toBe("request"));

    endpoints.pop()?.close();
    expect(readdirSync(place.folder)).toEqual([]);
    expect(await findApps(place)).toEqual([]);
  });

  it("have a new pipe and a new secret at each start", async () => {
    await (
      await open()
    ).ready;
    const first = file();
    endpoints.pop()?.close();
    await (
      await open()
    ).ready;
    const second = file();

    expect(first.pipe).toMatch(/^\\\\\.\\pipe\\sytui-[\w-]{43}$/u);
    expect(first.secret).toMatch(/^[\w-]{43}$/u);
    expect(
      new Set([first.pipe.slice(-43), first.secret, second.pipe.slice(-43), second.secret]).size,
    ).toBe(4);
  });

  it("are not asked for more than what Windows says of them", async () => {
    await (
      await open()
    ).ready;
    const asked = place.windows.asked;

    await findApps(place);
    (await connectTo(place, process.pid, 2000)).destroy();

    expect(place.windows.asked).toBe(asked + 1);
  });

  it("do not wait for Windows, and end before it has answered", async () => {
    const never = Promise.withResolvers<void>();
    place.windows.wait = never.promise;

    const endpoint = await open();
    expect(place.windows.asked).toBe(1);
    endpoint.close();
    await endpoint.ready;

    expect(place.windows.stopped).toBe(1);
    expect(existsSync(path())).toBe(false);
  });

  it("have no console when Windows does not answer", async () => {
    const never = Promise.withResolvers<void>();
    place.windows.wait = never.promise;
    const endpoint = await open();

    clock.pass(30_000);

    await expect(endpoint.ready).rejects.toThrow("did not tell in 30 s");
    expect(place.windows.stopped).toBeGreaterThan(0);
  });

  it("are not looked for when Windows does not answer", async () => {
    await (
      await open()
    ).ready;
    const never = Promise.withResolvers<void>();
    place.windows.wait = never.promise;

    const found = findApps(place);
    clock.pass(30_000);

    await expect(found).rejects.toThrow("did not tell in 30 s");
    expect(place.windows.stopped).toBe(1);
  });

  it("write no secret into a folder or a file that others can read", async () => {
    const { folder } = place.windows;
    place.windows.folder = [...folder, EVERYONE];
    await expect((await open()).ready).rejects.toThrow("other users have rights");
    expect(readdirSync(place.folder)).toEqual([]);

    place.windows.folder = folder;
    place.windows.file = () => [...folder, EVERYONE];
    await expect((await open()).ready).rejects.toThrow("is not private");
    expect(readdirSync(place.folder)).toEqual([]);
  });

  it("are not looked for in a folder or a file that others can read", async () => {
    await (
      await open()
    ).ready;
    const { folder } = place.windows;

    place.windows.file = () => [...folder, EVERYONE];
    expect(await findApps(place)).toEqual([]);
    await expect(connectTo(place, process.pid, 2000)).rejects.toThrow("is gone");

    place.windows.folder = [...folder, EVERYONE];
    await expect(findApps(place)).rejects.toThrow("other users have rights");
    expect(existsSync(path())).toBe(true);
  });

  it("are refused when the folder is a link", async () => {
    await (
      await open()
    ).ready;
    renameSync(place.folder, `${place.folder}-real`);
    symlinkSync(`${place.folder}-real`, place.folder);

    await expect(findApps(place)).rejects.toThrow("is a link");
    endpoints.pop()?.close();

    expect(readdirSync(place.folder)).toEqual([`${process.pid}.json`]);
  });

  it.each([
    "\\\\server\\pipe\\sytui-",
    "\\\\.\\pipe\\other-",
    "\\\\.\\pipe\\..\\sytui-",
    "/tmp/sytui-",
  ])("are not reached at %s", async (start) => {
    await (
      await open()
    ).ready;
    const squatter = await squat(`${"a".repeat(42)}x`);
    const body = fields(JSON.parse(readFileSync(path(), "utf8")));
    writeFileSync(path(), JSON.stringify({ ...body, pipe: `${start}${"a".repeat(42)}x` }));

    expect(await findApps(place)).toEqual([]);
    expect(squatter.count()).toBe(0);
  });

  it("are forgotten with their files when they died, and not even connected to", async () => {
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    await (
      await open()
    ).ready;
    const { pipe } = file();
    const body = fields(JSON.parse(readFileSync(path(), "utf8")));
    endpoints.pop()?.close();
    const squatter = await squat(pipe);

    writeFileSync(path(dead), JSON.stringify({ ...body, pid: dead, process: `1337${dead}` }));
    expect(await findApps(place)).toEqual([]);
    expect(existsSync(path(dead))).toBe(false);

    // Another process has the number of the dead app by now.
    writeFileSync(path(), JSON.stringify({ ...body, process: "1" }));
    expect(await findApps(place)).toEqual([]);
    expect(existsSync(path())).toBe(false);

    expect(squatter.count()).toBe(0);
  });

  it("are left alone when Windows tells nothing of their process", async () => {
    await (
      await open()
    ).ready;
    place.windows.started = () => null;

    expect(await findApps(place)).toEqual([]);
    expect(existsSync(path())).toBe(true);
  });

  it("are sent no request when somebody else listens in their place", async () => {
    mkdirSync(place.folder, { recursive: true });
    const pipe = `\\\\.\\pipe\\sytui-${"s".repeat(43)}`;
    const body = { ...APP, pipe, secret: "k".repeat(43), process: `1337${process.pid}` };
    writeFileSync(path(), JSON.stringify(body));
    const squatter = await squat(pipe);

    const { exit, out, notes } = await command(place, clock, "console");

    expect([exit, out]).toEqual([5, ""]);
    expect(notes).toContain("did not prove");
    expect(squatter.lines).toEqual([expect.stringMatching(/^[\w-]{43}\n$/u)]);
  });

  it("are given up on when they are stuck", async () => {
    mkdirSync(place.folder, { recursive: true });
    const pipe = `\\\\.\\pipe\\sytui-${"s".repeat(43)}`;
    const body = { ...APP, pipe, secret: "k".repeat(43), process: `1337${process.pid}` };
    writeFileSync(path(), JSON.stringify(body));
    let connected = 0;
    const server = createServer((socket) => {
      sockets.push(socket);
      connected += 1;
    });
    servers.push(server);
    server.listen(socketOf(root(), pipe));
    await once(server, "listening");

    const result = command(place, clock, "console");
    await eventually(() => expect(connected).toBe(2));
    clock.pass(2000);

    expect((await result).exit).toBe(5);
    expect((await result).notes).toContain("did not answer in 2 s");
  });

  it("keep their pipe as long as another program holds their file", async () => {
    const endpoint = await open();
    await endpoint.ready;
    const { pipe } = file();
    const body = readFileSync(path(), "utf8");
    chmodSync(place.folder, 0o500);

    endpoint.close();
    expect(readFileSync(path(), "utf8")).toBe(body);
    await expect(squat(pipe)).rejects.toThrow("EADDRINUSE");
    await expect(command(place, clock, "console")).resolves.toMatchObject({ exit: 5, out: "" });
    expect(heard).toBe("");

    chmodSync(place.folder, 0o700);
    clock.pass(1000);
    expect(existsSync(path())).toBe(false);
    expect((await squat(pipe)).count()).toBe(0);
  });

  it("do not take the file of the next one away", async () => {
    const first = await open();
    await first.ready;
    // Windows gives the number of a file to no other one; Linux does, unless a name still holds it.
    linkSync(path(), join(root(), "held"));
    chmodSync(place.folder, 0o500);
    first.close();
    chmodSync(place.folder, 0o700);
    await (
      await open()
    ).ready;
    const second = file();

    clock.pass(1000);

    expect(file()).toEqual(second);
    expect(await findApps(place)).toEqual([APP]);
  });

  it("are listed and given up on in time while all of their pipe is taken", async () => {
    await (
      await open()
    ).ready;
    place.windows.busy = true;

    const listed = command(place, clock, "apps", "--json");
    await eventually(() => expect(place.windows.dialed).toBe(1));
    clock.pass(500);
    expect((await listed).out).toContain('"app":"orders"');

    const read = command(place, clock, "console");
    await eventually(() => expect(place.windows.dialed).toBe(2));
    clock.pass(500);
    await eventually(() => expect(place.windows.dialed).toBe(3));
    clock.pass(2000);
    const { exit, notes } = await read;
    expect(exit).toBe(5);
    expect(notes).toContain("did not answer in 2 s");
  });

  it.each(["\\\\server\\share\\me", "\\\\?\\UNC\\server\\share", "/home/me"])(
    "have no place at %s",
    (local) => {
      const real = process.platform;
      vi.stubEnv("LOCALAPPDATA", local);
      Object.defineProperty(process, "platform", { value: "win32" });
      try {
        expect(() => consolePlace()).toThrow("not on a drive of this computer");
      } finally {
        Object.defineProperty(process, "platform", { value: real });
        vi.unstubAllEnvs();
      }
    },
  );

  it("leave files that are not theirs", async () => {
    mkdirSync(place.folder, { recursive: true });
    writeFileSync(join(place.folder, "notes.json"), "mine");
    writeFileSync(path(process.ppid), "");

    await (
      await open()
    ).ready;
    await findApps(place);

    expect(readdirSync(place.folder).toSorted()).toEqual(
      [`${process.pid}.json`, `${process.ppid}.json`, "notes.json"].toSorted(),
    );
  });
});
