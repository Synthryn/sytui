import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  admitViewer,
  ConsoleGate,
  greetApp,
  randomText,
  type PipeSecret,
} from "../../src/console/folder-proof.ts";
import { eventually } from "../support/eventually.ts";
import { fakeClock, localAddress, type FakeClock } from "./start-support.ts";

const PIPE = `\\\\.\\pipe\\sytui-${"p".repeat(43)}`;

describe("the two ends of a pipe", () => {
  let root: string;
  let address: string;
  let clock: FakeClock;
  let known: PipeSecret;
  let gate: ConsoleGate;
  let server: Server;
  let welcomed: Socket[];
  let connected: number;
  /** What came to the server behind the gate, which answers each part. */
  let asked: string;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "sytui-con-"));
    address = localAddress(root);
    clock = fakeClock();
    known = { pipe: PIPE, secret: randomText() };
    welcomed = [];
    connected = 0;
    asked = "";
    gate = new ConsoleGate(known, clock, (socket) => {
      welcomed.push(socket);
      socket.on("data", (chunk: Buffer) => {
        asked += chunk.toString("latin1");
        socket.write("answer\n");
      });
    });
    server = createServer({ allowHalfOpen: true }, (socket) => {
      connected += 1;
      gate.admit(socket);
    });
    server.listen(address);
    await once(server, "listening");
  });
  afterEach(() => {
    for (const socket of [...sockets.splice(0), ...welcomed]) socket.destroy();
    gate.close();
    server.close();
    rmSync(root, { recursive: true });
  });

  interface Peer {
    readonly socket: Socket;
    readonly heard: () => string;
    readonly closed: Promise<unknown>;
  }

  function dial(to = address): Peer {
    const socket = connect(to);
    sockets.push(socket);
    socket.on("error", () => undefined);
    let heard = "";
    return {
      socket,
      heard: () => heard,
      closed: new Promise((resolve) => {
        socket.once("close", resolve).on("data", (chunk: Buffer) => {
          heard += chunk.toString("latin1");
        });
      }),
    };
  }

  /** A server in the app's place, which gets each line of a viewer. */
  async function listener(answer: (line: string, socket: Socket) => void): Promise<string> {
    const at = localAddress(root);
    const other = createServer((socket) => {
      sockets.push(socket);
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => answer(chunk.toString("latin1").trimEnd(), socket));
    });
    other.listen(at);
    await once(other, "listening");
    other.unref();
    return at;
  }

  function viewer(to = address): Socket {
    const socket = connect(to);
    sockets.push(socket);
    socket.on("error", () => undefined);
    return socket;
  }

  it("meet, and what the viewer sends with its proof reaches the server behind", async () => {
    const socket = viewer();

    expect(await greetApp(socket, known)).toBe(true);
    socket.write("request\n");
    let answered = "";
    socket.on("data", (chunk: Buffer) => {
      answered += chunk.toString("latin1");
    });
    socket.resume();

    await eventually(() => expect(answered).toBe("answer\n"));
    expect(asked).toBe("request\n");
  });

  it("never send the secret", async () => {
    const seen: string[] = [];
    const at = await listener((line, socket) => {
      seen.push(line);
      const through = viewer();
      through.on("data", (chunk: Buffer) => {
        seen.push(chunk.toString("latin1"));
        socket.write(chunk);
      });
      through.write(`${line}\n`);
    });

    await greetApp(viewer(at), known);

    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.join("\n")).not.toContain(known.secret);
  });

  it.each([
    ["another secret", (): PipeSecret => ({ pipe: PIPE, secret: randomText() })],
    ["another pipe", (): PipeSecret => ({ ...known, pipe: PIPE.replace("ppp", "qqq") })],
  ])("part when the viewer knows %s: neither says more", async (_what, make) => {
    const socket = viewer();

    expect(await greetApp(socket, make())).toBe(false);
    socket.destroy();

    expect(welcomed).toEqual([]);
  });

  it("tell a viewer without proof nothing but a nonce and a proof", async () => {
    const { socket, heard, closed } = dial();
    socket.write(`${randomText()}\n`);
    await eventually(() => expect(heard()).toMatch(/\n/u));
    socket.write(`${randomText()}\n`);
    await closed;

    expect(heard()).toMatch(/^[\w-]{43} [\w-]{43}\n$/u);
    expect(welcomed).toEqual([]);
  });

  it("do not take the app's own proof back", async () => {
    const { socket, heard, closed } = dial();
    socket.write(`${randomText()}\n`);
    await eventually(() => expect(heard()).toMatch(/\n/u));
    socket.write(`${heard().trimEnd().slice(44)}\n`);
    await closed;

    expect(welcomed).toEqual([]);
  });

  it("do not take a proof that was given on another connection", async () => {
    const proofs: string[] = [];
    const relay = (line: string, socket: Socket): void => {
      const through = dial();
      through.socket.write(`${line}\n`);
      through.socket.once("data", (chunk: Buffer) => socket.write(chunk));
    };
    const turns = [relay];
    const at = await listener((line, socket) => {
      proofs.push(line);
      turns.shift()?.(line, socket);
    });
    await greetApp(viewer(at), known);
    await eventually(() => expect(proofs).toHaveLength(2));

    const again = dial();
    again.socket.write(`${proofs[0]}\n`);
    await eventually(() => expect(again.heard()).toMatch(/\n/u));
    again.socket.write(`${proofs[1]}\n`);
    await again.closed;

    expect(welcomed).toEqual([]);
  });

  it.each([
    ["nothing it can read", () => "hello"],
    ["the viewer's own nonce", (nonce: string) => `${nonce} ${nonce}`],
    ["a proof of somebody else", () => `${"n".repeat(43)} ${"m".repeat(43)}`],
    ["too much", () => "x".repeat(5000)],
  ])("give no proof to a listener that answers with %s", async (_what, reply) => {
    const lines: string[] = [];
    const at = await listener((line, socket) => {
      lines.push(line);
      socket.write(`${reply(line)}\n`);
    });

    expect(await greetApp(viewer(at), known)).toBe(false);
    expect(lines).toHaveLength(1);
  });

  it("part when one line is too long", async () => {
    const { socket, closed } = dial();

    socket.write("x".repeat(88));
    await closed;

    expect(welcomed).toEqual([]);
  });

  /** Proves that it knows the secret, and sends `more` in the same piece. */
  async function prove(more: string): Promise<Peer> {
    const peer = dial();
    const turns = [
      (line: string, socket: Socket): void => {
        peer.socket.write(`${line}\n`);
        peer.socket.once("data", (chunk: Buffer) => socket.write(chunk));
      },
      (line: string): void => void peer.socket.write(`${line}\n${more}`),
    ];
    const at = await listener((line, socket) => turns.shift()?.(line, socket));
    await greetApp(viewer(at), known);
    return peer;
  }

  it("meet when the longest request comes in one piece with the proof", async () => {
    await prove("x".repeat(4097));

    await eventually(() => expect(asked).toHaveLength(4097));
  });

  // 44 bytes of proof and its line break. On Windows a full piece of 64 KiB could block the process,
  // and with it this test, for ever.
  it.each([4098, 65_536 - 44])("part when %i bytes come with the proof", async (length) => {
    const { socket } = await prove("x".repeat(length));
    await eventually(() => expect([socket.closed, welcomed.length > 0]).toContain(true));

    expect(welcomed).toEqual([]);
  });

  it("part after five seconds without a proof", async () => {
    const silent = dial();
    await eventually(() => expect(connected).toBe(1));
    clock.pass(4999);
    const proving = viewer();
    expect(await greetApp(proving, known)).toBe(true);
    await eventually(() => expect(welcomed).toHaveLength(1));

    clock.pass(1);
    await silent.closed;
    clock.pass(10_000);

    expect(welcomed[0]?.destroyed).toBe(false);
  });

  it("leave room for a viewer whoever else holds on", async () => {
    const silent = Array.from({ length: 70 }, () => dial());
    await eventually(() => expect(connected).toBe(70));

    const socket = viewer();
    expect(await greetApp(socket, known)).toBe(true);

    await eventually(() => expect(welcomed).toHaveLength(1));
    // Which ones had to go is open: a busy pipe does not take them in the order they came.
    await eventually(() =>
      expect(silent.filter(({ socket: { destroyed } }) => destroyed)).toHaveLength(7),
    );
  });

  it("keep a viewer that has sent its nonce, however many others come", async () => {
    const through = viewer();
    let flood: Socket[] = [];
    const held = Promise.withResolvers<() => void>();
    const turns = [
      (line: string, socket: Socket): void => {
        through.write(`${line}\n`);
        // The app's answer is held back until it has more connections than it keeps.
        through.once("data", (chunk: Buffer) => {
          flood = Array.from({ length: 70 }, () => dial().socket);
          held.resolve(() => void socket.write(chunk));
        });
      },
      (line: string): void => void through.write(`${line}\n`),
    ];
    const at = await listener((line, socket) => turns.shift()?.(line, socket));
    const greeted = greetApp(viewer(at), known);
    const answer = await held.promise;
    await eventually(() => expect(connected).toBe(71));
    await eventually(() => expect(flood[0]?.closed).toBe(true));

    answer();

    expect(await greeted).toBe(true);
    await eventually(() => expect(welcomed).toHaveLength(1));
  });

  it("let nobody in once the gate is closed", async () => {
    gate.close();

    expect(await greetApp(viewer(), known)).toBe(false);
    expect(welcomed).toEqual([]);
  });

  it("end when the other one leaves in the middle", async () => {
    const at = await listener((_line, socket) => socket.end());

    expect(await greetApp(viewer(at), known)).toBe(false);

    const socket = viewer();
    socket.destroy();
    expect(await admitViewer(socket, known, () => undefined)).toBe(false);
  });
});
