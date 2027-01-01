import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Server } from "node:net";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  connectTo,
  findApps,
  openEndpoint,
  type ConsoleEndpoint,
  type UnixPlace,
} from "../../src/console/folder.ts";
import { lookAt } from "../../src/console/folder-shared.ts";
import type { AppRecord } from "../../src/console/schema.ts";
import { scratchPlace } from "./start-support.ts";

const APP: AppRecord = {
  v: 1,
  type: "app",
  app: "orders",
  pid: process.pid,
  folder: "/srv/orders",
  command: "node app.js",
  started: "2027-01-01T10:00:00.000Z",
};

/** The pid of a process that has ended. */
function deadPid(): number {
  return spawnSync(process.execPath, ["-e", ""]).pid;
}

/** `place` with everything that `belongs` picks owned by another user. */
function withAnother(place: UnixPlace, belongs: (target: string) => boolean): UnixPlace {
  return {
    ...place,
    look: (target) => {
      const found = lookAt(target);
      return found !== null && belongs(target) ? { ...found, uid: found.uid + 1 } : found;
    },
  };
}

describe.skipIf(process.platform === "win32")("the folder of running apps on Unix", () => {
  let place: ReturnType<typeof scratchPlace>;
  const endpoints: ConsoleEndpoint[] = [];
  const servers: Server[] = [];

  beforeEach(() => {
    place = scratchPlace();
  });
  afterEach(() => {
    for (const endpoint of endpoints.splice(0)) endpoint.close();
    for (const server of servers.splice(0)) server.close();
    place.remove();
  });

  async function open(at: UnixPlace = place): Promise<void> {
    endpoints.push(await openEndpoint(at, APP, (viewer) => viewer.destroy()));
  }

  const path = (name: string): string => join(place.folder, name);

  /** A socket at `name` that nobody listens on, as a killed app leaves it. */
  function leaveSocket(name: string): void {
    const script = `require("node:net").createServer().listen(${JSON.stringify(path(name))}, () => process.kill(process.pid, "SIGKILL"))`;
    spawnSync(process.execPath, ["-e", script]);
    expect(lookAt(path(name))?.kind).toBe("socket");
  }

  it("holds a running app, for its user alone, until the app ends", async () => {
    await open();

    expect(await findApps(place)).toEqual([APP]);
    expect(statSync(place.folder).mode & 0o777).toBe(0o700);
    for (const name of [`${process.pid}.sock`, `${process.pid}.json`]) {
      expect(Number(lookAt(path(name))?.mode) & 0o777).toBe(0o600);
    }

    endpoints.pop()?.close();
    expect(readdirSync(place.folder)).toEqual([]);
    expect(await findApps(place)).toEqual([]);
  });

  it("is not made by who only looks", async () => {
    expect(await findApps(place)).toEqual([]);
    expect(existsSync(place.folder)).toBe(false);
  });

  const unsafe: readonly {
    readonly why: string;
    readonly message: RegExp;
    readonly make: (at: UnixPlace) => UnixPlace;
  }[] = [
    {
      why: "gives others rights",
      message: /other users have rights on it; run chmod 700/u,
      make: (at) => {
        mkdirSync(at.folder);
        chmodSync(at.folder, 0o710);
        return at;
      },
    },
    {
      why: "belongs to another user",
      message: /belongs to another user/u,
      make: (at) => {
        mkdirSync(at.folder, { mode: 0o700 });
        return withAnother(at, (target) => target === at.folder);
      },
    },
    {
      why: "lies in a folder of another user",
      message: /other users can replace it/u,
      make: (at) => {
        mkdirSync(at.folder, { mode: 0o700 });
        const parent = realpathSync(dirname(at.folder));
        return withAnother(at, (target) => target === parent);
      },
    },
    {
      why: "is a link",
      message: /is a link or no folder/u,
      make: (at) => {
        mkdirSync(`${at.folder}-real`, { mode: 0o700 });
        symlinkSync(`${at.folder}-real`, at.folder);
        return at;
      },
    },
    {
      why: "can be replaced by others",
      message: /other users can replace it/u,
      make: (at) => {
        mkdirSync(at.folder, { mode: 0o700 });
        chmodSync(join(at.folder, ".."), 0o777);
        return at;
      },
    },
  ];

  it.each(unsafe)("is refused by the app and by the viewer when it $why", async (given) => {
    const at = given.make(place);

    await expect(open(at)).rejects.toThrow(given.message);
    await expect(findApps(at)).rejects.toThrow(given.message);
    await expect(connectTo(at, process.pid, 2000)).rejects.toThrow(given.message);
    expect(readdirSync(realpathSync(at.folder))).toEqual([]);
  });

  it.each(["sock", "json"])(
    "is not written through a link in place of the .%s file",
    async (kind) => {
      mkdirSync(place.folder, { mode: 0o700 });
      const victim = join(place.folder, "..", "victim");
      writeFileSync(victim, "untouched");
      symlinkSync(victim, path(`${process.pid}.${kind}`));

      await expect(open()).rejects.toThrow(/in the way/u);

      expect(readFileSync(victim, "utf8")).toBe("untouched");
      expect(readdirSync(place.folder)).toEqual([`${process.pid}.${kind}`]);
    },
  );

  it("shows no app whose socket is a link", async () => {
    await open();
    symlinkSync(path(`${process.pid}.sock`), path("1.sock"));

    expect(await findApps(place)).toEqual([APP]);
    await expect(connectTo(place, 1, 2000)).rejects.toThrow(/is gone/u);
  });

  it("is rid of this user's dead apps, and of nothing else", async () => {
    await open();
    const dead = deadPid();
    leaveSocket(`${dead}.sock`);
    writeFileSync(path(`${dead}.json`), "{}", { mode: 0o600 });
    const other = deadPid();
    symlinkSync("/etc/hosts", path(`${other}.json`));
    writeFileSync(path("notes.txt"), "mine");
    // The number of a dead app that a living process has now.
    leaveSocket(`${process.ppid}.sock`);

    expect(await findApps(place)).toEqual([APP]);

    expect(readdirSync(place.folder).toSorted()).toEqual(
      [
        `${process.pid}.json`,
        `${process.pid}.sock`,
        `${process.ppid}.sock`,
        `${other}.json`,
        "notes.txt",
      ].toSorted(),
    );
  });

  it("is rid of the socket of an app that was killed before it gave it its name", async () => {
    mkdirSync(place.folder, { mode: 0o700 });
    const dead = deadPid();
    leaveSocket(`${dead}.0123abcd`);
    leaveSocket(`${process.ppid}.0123abcd`);
    writeFileSync(path(`${dead}.4567abcd`), "no socket");
    // Of an app in another container, whose process is not seen here.
    const elsewhere = createServer().listen(path(`${dead}.89abcdef`));
    servers.push(elsewhere);
    await once(elsewhere, "listening");

    expect(await findApps(place)).toEqual([]);

    expect(readdirSync(place.folder).toSorted()).toEqual(
      [`${process.ppid}.0123abcd`, `${dead}.4567abcd`, `${dead}.89abcdef`].toSorted(),
    );
  });

  it("keeps the files of a dead app that look like another user's", async () => {
    mkdirSync(place.folder, { mode: 0o700 });
    const dead = deadPid();
    writeFileSync(path(`${dead}.json`), "{}", { mode: 0o600 });

    await findApps(withAnother(place, (target) => target.endsWith(".json")));

    expect(readdirSync(place.folder)).toEqual([`${dead}.json`]);
  });

  it("is taken over from a dead app that had the same process number", async () => {
    mkdirSync(place.folder, { mode: 0o700 });
    leaveSocket(`${process.pid}.sock`);
    writeFileSync(path(`${process.pid}.json`), "{}", { mode: 0o600 });

    await open();

    expect(await findApps(place)).toEqual([APP]);
  });

  it.each([
    ["a link to a folder of the user", (real: string, at: string) => symlinkSync(real, at)],
    ["another folder", (real: string, at: string) => renameSync(real, at)],
  ])("loses nothing of %s that took its place", async (_what, replace) => {
    await open();
    const names = [`${process.pid}.json`, `${process.pid}.sock`];
    const real = join(place.folder, "..", "real");
    mkdirSync(real, { mode: 0o700 });
    renameSync(place.folder, `${place.folder}-moved`);
    replace(real, place.folder);
    writeFileSync(path(`${process.pid}.json`), "mine");
    leaveSocket(`${process.pid}.sock`);

    endpoints.pop()?.close();

    expect(readdirSync(place.folder).toSorted()).toEqual(names);
    expect(readFileSync(path(`${process.pid}.json`), "utf8")).toBe("mine");
  });

  it("is left to a living app at the same number", async () => {
    mkdirSync(place.folder, { mode: 0o700 });
    const server = createServer((socket) => socket.destroy());
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(path(`${process.pid}.sock`), resolve);
    });

    await expect(open()).rejects.toThrow(/another app uses/u);
    expect(readdirSync(place.folder)).toEqual([`${process.pid}.sock`]);
  });

  it("shows no app whose own description cannot be trusted", async () => {
    await open();
    const file = path(`${process.pid}.json`);
    for (const body of ["", "[]", JSON.stringify({ ...APP, pid: 1 }), "x".repeat(20_000)]) {
      writeFileSync(file, body);
      expect(await findApps(place)).toEqual([]);
    }
    writeFileSync(file, JSON.stringify({ ...APP, app: "a\u001b[2Jb" }));
    expect((await findApps(place)).map(({ app }) => app)).toEqual(["ab"]);
    chmodSync(file, 0o644);
    expect(await findApps(place)).toEqual([]);
  });

  it("can be looked into without Node taking later links for folders", async () => {
    await open();
    const root = realpathSync(mkdtempSync(join(tmpdir(), "sytui-links-")));
    try {
      mkdirSync(join(root, "app", "node_modules"), { recursive: true });
      for (const name of ["one", "two"]) {
        mkdirSync(join(root, "store", name), { recursive: true });
        writeFileSync(join(root, "store", name, "index.js"), "");
        symlinkSync(join(root, "store", name), join(root, "app", "node_modules", name));
      }
      const { resolve } = createRequire(join(root, "app", "main.js"));
      expect(resolve("one")).toBe(join(root, "store", "one", "index.js"));

      place.look(path(`${process.pid}.sock`));

      expect(resolve("two")).toBe(join(root, "store", "two", "index.js"));
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});
