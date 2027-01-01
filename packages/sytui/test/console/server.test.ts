import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRecord } from "../../src/console/client-records.ts";
import type { AnswerRecord, ConsoleRecord, ConsoleRequest } from "../../src/console/schema.ts";
import { ConsoleServer, type ConsoleAnswers } from "../../src/console/server.ts";
import { eventually } from "../support/eventually.ts";
import { element, fakeClock, localAddress, type FakeClock } from "./start-support.ts";

const FOLLOW: ConsoleRequest = {
  v: 1,
  kind: "console",
  follow: true,
  since: null,
  level: "trace",
  source: null,
  limit: 10,
};
const ONCE: ConsoleRequest = { ...FOLLOW, follow: false };

/** For the `import` of a script. */
function sourceOf(name: string): string {
  return JSON.stringify(new URL(`../../src/console/${name}`, import.meta.url).href);
}

function printed(seq: number, message: string): ConsoleRecord {
  return {
    v: 1,
    type: "console",
    seq,
    time: "2027-01-01T10:00:00.000Z",
    level: "info",
    source: "app",
    message,
    stack: null,
    cut: false,
  };
}

function connections(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.getConnections((_error, count) => resolve(count));
  });
}

describe("the server of a console", () => {
  let root: string;
  let address: string;
  let clock: FakeClock;
  let listener: Server;
  let server: ConsoleServer;
  let answer: readonly AnswerRecord[];
  const followers = new Set<(record: ConsoleRecord) => void>();
  const viewers: Socket[] = [];

  const answers: ConsoleAnswers = {
    hello: () => ({
      v: 1,
      type: "hello",
      app: "orders",
      pid: 1,
      started: "2027-01-01T10:00:00.000Z",
      columns: 80,
      rows: 24,
      route: "cell",
      cellPixels: null,
    }),
    read: () => answer,
    whenReadable: (ready) => ready(),
    follow: (_query, follower) => {
      followers.add(follower);
      return () => void followers.delete(follower);
    },
  };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "sytui-con-"));
    address = localAddress(root);
    clock = fakeClock();
    answer = [];
    server = new ConsoleServer(answers, clock);
    listener = createServer({ allowHalfOpen: true }, server.welcome);
    listener.listen(address);
    await once(listener, "listening");
  });
  afterEach(() => {
    for (const viewer of viewers.splice(0)) viewer.destroy();
    server.close();
    listener.close();
    followers.clear();
    rmSync(root, { recursive: true });
  });

  /** Another server takes the connections from now on. */
  function replaceServer(own: ConsoleAnswers): void {
    server = new ConsoleServer(own, clock);
    listener.removeAllListeners("connection");
    listener.on("connection", server.welcome);
  }

  interface Seen {
    readonly socket: Socket;
    readonly records: () => AnswerRecord[];
    /** All records, once the server closed the connection. */
    readonly all: Promise<AnswerRecord[]>;
  }

  function view(...sent: readonly (string | object)[]): Seen {
    const socket = connect(address);
    viewers.push(socket);
    let text = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      text += chunk;
    });
    socket.on("error", () => undefined);
    for (const part of sent) {
      socket.write(typeof part === "string" ? part : `${JSON.stringify(part)}\n`);
    }
    // A line that was cut off is no record.
    const records = (): AnswerRecord[] => text.split("\n").slice(0, -1).map(readRecord);
    return { socket, records, all: once(socket, "close").then(records) };
  }

  /** Followers that the server has taken on, each with its greeting. */
  async function follow(count: number): Promise<Seen[]> {
    const seen = Array.from({ length: count }, () => view(FOLLOW));
    await eventually(() => expect(followers.size).toBe(count));
    return seen;
  }

  it("answers with a greeting and the records, then closes", async () => {
    answer = [printed(1, "a"), printed(2, "b")];

    expect(await view(ONCE).all).toEqual([answers.hello(), ...answer]);
  });

  it("answers a request that comes in pieces", async () => {
    const text = `${JSON.stringify(ONCE)}\n`;

    expect(await view(text.slice(0, 10), text.slice(10)).all).toEqual([answers.hello()]);
  });

  it.skipIf(process.platform === "win32")(
    "answers a viewer that closed its own side, which a pipe does not have",
    async () => {
      const seen = view(ONCE);
      seen.socket.end();

      expect(await seen.all).toEqual([answers.hello()]);
    },
  );

  it("goes on with what comes later for one that follows", async () => {
    answer = [printed(1, "a")];
    const [seen] = await follow(1);
    for (const follower of followers) follower(printed(2, "b"));
    server.close();

    expect(await seen?.all).toEqual([answers.hello(), printed(1, "a"), printed(2, "b")]);
    // The viewer can hear of the end before the app does.
    await eventually(() => expect(followers.size).toBe(0));
  });

  const BAD: Readonly<Record<string, string | object>> = {
    "no JSON": "hello\n",
    "a list": "[1]\n",
    "an unknown kind": { ...ONCE, kind: "press" },
    "a missing field": { v: 1, kind: "screen" },
    "a field of the wrong type": { ...ONCE, follow: "yes" },
    "an unknown level": { ...ONCE, level: "loud" },
    "a time that is none": { ...ONCE, since: "yesterday" },
    "a limit past the most": { ...ONCE, limit: 2001 },
    "a limit of none": { v: 1, kind: "frames", limit: 0 },
    "a fraction": { v: 1, kind: "frames", limit: 1.5 },
  };

  it.each(Object.entries(BAD))("refuses %s without repeating it", async (_what, sent) => {
    expect(await view(sent).all).toEqual([
      {
        v: 1,
        type: "failure",
        reason: "request",
        message: "the request is not one this app knows",
      },
    ]);
  });

  it("refuses two selectors, and a name without a role", async () => {
    const query = {
      v: 1,
      kind: "elements",
      id: null,
      testId: null,
      role: null,
      name: null,
      text: null,
      at: null,
      styles: false,
      limit: 5,
    };

    expect(await view(query).all).toEqual([answers.hello()]);
    for (const wrong of [
      { ...query, id: "a", role: "b" },
      { ...query, name: "a" },
    ]) {
      expect(await view(wrong).all).toMatchObject([{ type: "failure", reason: "request" }]);
    }
  });

  it("says which version it speaks", async () => {
    const records = await view({ ...ONCE, v: 2 }).all;

    expect(records).toMatchObject([{ type: "failure", reason: "version" }]);
    expect(JSON.stringify(records)).toContain("version 1");
  });

  it.each([`${"x".repeat(5000)}\n`, "x".repeat(5000)])(
    "refuses a request of more than 4 KiB",
    async (sent) => {
      const records = await view(sent).all;

      expect(records).toMatchObject([{ type: "failure", reason: "request" }]);
      expect(JSON.stringify(records)).toContain("4096");
    },
  );

  it("refuses a fifth follower, takes the next once one has left, and answers others", async () => {
    const [first] = await follow(4);

    expect(await view(FOLLOW).all).toMatchObject([{ type: "failure", reason: "too-many-viewers" }]);
    expect(await view(ONCE).all).toEqual([answers.hello()]);

    first?.socket.destroy();
    await eventually(() => expect(followers.size).toBe(3));
    view(FOLLOW);
    await eventually(() => expect(followers.size).toBe(4));
  });

  it("refuses a fifth that reads once while four others do", async () => {
    const ready: (() => void)[] = [];
    replaceServer({ ...answers, whenReadable: (answerNow) => void ready.push(answerNow) });
    const seen = Array.from({ length: 4 }, () => view(ONCE));
    await eventually(() => expect(ready).toHaveLength(4));

    expect(await view(ONCE).all).toMatchObject([{ type: "failure", reason: "too-many-viewers" }]);

    for (const answerNow of ready) answerNow();
    for (const { all } of seen) expect(await all).toEqual([answers.hello()]);
  });

  it("drops what a viewer sends after its request, and lets go who sends on and on", async () => {
    const [quiet] = await follow(1);
    quiet?.socket.write("a little more\n");
    const flood = view(FOLLOW);
    await eventually(() => expect(followers.size).toBe(2));
    flood.socket.write("x".repeat(5000));

    await flood.all;
    await eventually(() => expect(followers.size).toBe(1));
    for (const follower of followers) follower(printed(1, "still here"));
    await eventually(() => expect(quiet?.records()).toHaveLength(2));
  });

  it("reads no further than an answer may be long", async () => {
    let taken = 0;
    function* endless(): Generator<AnswerRecord> {
      for (;;) {
        taken += 1;
        yield element({ text: "x".repeat(100_000) });
      }
    }
    replaceServer({ ...answers, read: endless });

    expect(await view(ONCE).all).toMatchObject([{ type: "failure", reason: "too-large" }]);
    expect(taken).toBe(42);
  });

  it("refuses an answer of more than 4 MiB as a whole", async () => {
    answer = Array.from({ length: 50 }, () => element({ text: "x".repeat(100_000) }));

    expect(await view(ONCE).all).toMatchObject([{ type: "failure", reason: "too-large" }]);
  });

  it("says that the app failed to read itself, not why", async () => {
    replaceServer({
      ...answers,
      read: () => {
        throw new Error("hunter2");
      },
    });

    const records = await view(ONCE).all;

    expect(records).toMatchObject([{ type: "failure", reason: "failed" }]);
    expect(JSON.stringify(records)).not.toContain("hunter2");
  });

  it("drops the oldest records of a viewer that reads too slowly, and says how many", async () => {
    const slow = view(FOLLOW);
    await eventually(() => expect(slow.records()).toHaveLength(1));
    slow.socket.pause();
    const sent = 400;
    for (let seq = 1; seq <= sent; seq += 1) {
      for (const follower of followers) follower(printed(seq, "x".repeat(8000)));
    }
    server.close();
    slow.socket.resume();

    const records = await slow.all;

    const kept = records.filter((record) => record.type === "console").map(({ seq }) => seq);
    const dropped = records.filter((record) => record.type === "dropped").map(({ count }) => count);
    expect(dropped).toHaveLength(1);
    expect(kept.length + Number(dropped[0])).toBe(sent);
    expect(kept.at(-1)).toBe(sent);
    // The 256 KiB it queues, and what the two sockets hold.
    expect(kept.length * 8000).toBeLessThan(262_144 + 600_000);
    // The notice stands where the gap is: after the greeting and the records before it.
    const before = records.findIndex((record) => record.type === "dropped") - 1;
    expect(kept[before]).toBe(before + Number(dropped[0]) + 1);
  });

  it("cuts off a viewer that reads nothing for ten seconds", async () => {
    answer = Array.from({ length: 30 }, () => element({ text: "x".repeat(100_000) }));
    const stuck = view(ONCE);
    stuck.socket.pause();
    const closed = once(stuck.socket, "close");
    await eventually(async () => expect(await connections(listener)).toBe(1));
    // The answer is under way, which the free place for a reader shows.
    expect(await view(ONCE).all).toHaveLength(31);

    clock.pass(9_999);
    expect(await connections(listener)).toBe(1);
    clock.pass(1);
    await eventually(async () => expect(await connections(listener)).toBe(0));

    stuck.socket.resume();
    await closed;
    expect(stuck.socket.bytesRead).toBeLessThan(3_000_000);
  });

  it("cuts off who connects and asks nothing", async () => {
    const silent = view();
    await once(silent.socket, "connect");
    await view(ONCE).all;

    clock.pass(10_000);

    expect(await silent.all).toEqual([]);
  });

  it("does not keep the process alive, whoever reads", () => {
    // With the real folder and access lists of this system.
    const script = `
      import { connectTo, consoleFolder, consolePlace, findApps } from ${sourceOf("folder.ts")};
      import { openAppConsole } from ${sourceOf("start.ts")};
      consoleFolder.current = process.argv[1];
      await openAppConsole("orders");
      const place = consolePlace();
      while ((await findApps(place)).length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const viewer = await connectTo(place, process.pid, 10_000);
      viewer.write(${JSON.stringify(`${JSON.stringify(FOLLOW)}\n`)});
      await new Promise((resolve) => viewer.once("data", resolve).resume());
      viewer.unref();
      process.stdout.write("greeted");
    `;
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        "--input-type=module",
        "-e",
        script,
        join(root, "apps"),
      ],
      {
        encoding: "utf8",
        cwd: fileURLToPath(new URL("../..", import.meta.url)),
        timeout: 30_000,
      },
    );

    expect([child.stdout, child.stderr, child.status]).toEqual(["greeted", "", 0]);
  });
});
