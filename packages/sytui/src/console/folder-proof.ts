import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Socket } from "node:net";
import { fireAndReport } from "../runtime/promise-observation.ts";
import type { Timer } from "../runtime/timers.ts";
import type { ConsoleClock } from "./log-clock.ts";
import { CONSOLE_LIMITS } from "./schema.ts";

/**
 * How the two ends of a pipe show each other that they know the secret of the app's file, without
 * sending it. Everybody sees a pipe's name and may listen on it once the app has gone.
 *
 *     viewer: <nonce>
 *     app:    <nonce> <proof>
 *     viewer: <proof>
 *
 * Each proof covers who gives it, the pipe and both nonces, so it is worth nothing on another
 * connection or sent back to its giver.
 */
export interface PipeSecret {
  readonly pipe: string;
  readonly secret: string;
}

/** 256 bits as text that stands in a pipe's name, in JSON and on a line. */
export function randomText(): string {
  return randomBytes(32).toString("base64url");
}

const TEXT = String.raw`[\w-]{43}`;
const NONCE = new RegExp(`^${TEXT}$`, "u");
const NONCE_AND_PROOF = new RegExp(`^(${TEXT}) (${TEXT})$`, "u");
const LONGEST_LINE = 87;
/**
 * What may come together with a line: a request and its line break. The rest of a full piece would
 * be stored, and on Windows a full store can make Node wait for ever in a call that blocks the app.
 */
const MOST_AFTER_LINE = CONSOLE_LIMITS.requestBytes + 1;

function proofOf(
  { pipe, secret }: PipeSecret,
  role: "app" | "viewer",
  viewerNonce: string,
  appNonce: string,
): string {
  return createHmac("sha256", secret)
    .update(["sytui-console-1", role, pipe, viewerNonce, appNonce].join("\0"))
    .digest("base64url");
}

function isSame(expected: string, given: string): boolean {
  const first = Buffer.from(expected);
  const second = Buffer.from(given);
  return first.length === second.length && timingSafeEqual(first, second);
}

/**
 * The app's end: whether the other one proved itself, `spoke` once it sent a nonce. The socket is
 * paused after it.
 */
export async function admitViewer(
  socket: Socket,
  known: PipeSecret,
  spoke: () => void,
): Promise<boolean> {
  const viewerNonce = await readLine(socket);
  if (viewerNonce === null || !NONCE.test(viewerNonce)) return false;
  spoke();
  const appNonce = randomText();
  socket.write(`${appNonce} ${proofOf(known, "app", viewerNonce, appNonce)}\n`);
  const proof = await readLine(socket);
  return proof !== null && isSame(proofOf(known, "viewer", viewerNonce, appNonce), proof);
}

/** The viewer's end: whether the app proved itself; only then it gets a proof in return. */
export async function greetApp(socket: Socket, known: PipeSecret): Promise<boolean> {
  const viewerNonce = randomText();
  socket.write(`${viewerNonce}\n`);
  const [, appNonce, proof] = NONCE_AND_PROOF.exec((await readLine(socket)) ?? "") ?? [];
  if (appNonce === undefined || proof === undefined) return false;
  if (!isSame(proofOf(known, "app", viewerNonce, appNonce), proof)) return false;
  socket.write(`${proofOf(known, "viewer", viewerNonce, appNonce)}\n`);
  return true;
}

/** The next line; null when it or what follows is too long, or at the end. What follows stays unread. */
function readLine(socket: Socket): Promise<string | null> {
  return new Promise((resolve) => {
    let line = Buffer.alloc(0);
    const settle = (result: string | null): void => {
      socket.off("data", read);
      socket.off("end", ended);
      socket.off("close", ended);
      socket.pause();
      resolve(result);
    };
    const ended = (): void => settle(null);
    const read = (chunk: Buffer): void => {
      const end = chunk.indexOf("\n");
      const after = end < 0 ? 0 : chunk.length - end - 1;
      if (line.length + (end < 0 ? chunk.length : end) > LONGEST_LINE || after > MOST_AFTER_LINE) {
        settle(null);
        return;
      }
      line = Buffer.concat([line, end < 0 ? chunk : chunk.subarray(0, end)]);
      if (end < 0) return;
      settle(line.toString("latin1"));
      if (after > 0) socket.unshift(chunk.subarray(end + 1));
    };
    if (socket.destroyed) {
      resolve(null);
      return;
    }
    socket.on("data", read);
    socket.once("end", ended);
    socket.once("close", ended);
    socket.resume();
  });
}

/**
 * Connections that have proved nothing yet. Everybody may open a pipe to read, in a loop too, so
 * there is room for a viewer to send its nonce between many of those.
 */
const MOST_UNPROVEN = 64;
const PROOF_MS = 5000;

/** Stands before the server of an app: a viewer gets to it, and counts there, once it has proved itself. */
export class ConsoleGate {
  readonly #known: PipeSecret;
  readonly #clock: ConsoleClock;
  readonly #welcome: (viewer: Socket) => void;
  /** Without a nonce so far, oldest first, and with one. */
  readonly #silent = new Set<Socket>();
  readonly #spoken = new Set<Socket>();
  #closed = false;

  constructor(known: PipeSecret, clock: ConsoleClock, welcome: (viewer: Socket) => void) {
    this.#known = known;
    this.#clock = clock;
    this.#welcome = welcome;
  }

  readonly admit = (socket: Socket): void => {
    socket.unref();
    socket.on("error", () => undefined);
    if (this.#closed) {
      socket.destroy();
      return;
    }
    if (this.#silent.size + this.#spoken.size >= MOST_UNPROVEN) this.#dropOne();
    this.#silent.add(socket);
    const late = this.#clock.after(PROOF_MS, () => socket.destroy());
    fireAndReport(this.#receive(socket, late), () => socket.destroy());
  };

  /**
   * Who may only read the pipe can never send a nonce, so those go first. The oldest of them: a
   * viewer sends its own within milliseconds.
   */
  #dropOne(): void {
    const from = this.#silent.size > 0 ? this.#silent : this.#spoken;
    for (const oldest of from) {
      from.delete(oldest);
      oldest.destroy();
      return;
    }
  }

  async #receive(socket: Socket, late: Timer): Promise<void> {
    const proved = await admitViewer(socket, this.#known, () => {
      if (this.#silent.delete(socket)) this.#spoken.add(socket);
    });
    late.cancel();
    this.#silent.delete(socket);
    this.#spoken.delete(socket);
    if (!proved || this.#closed || socket.destroyed) {
      socket.destroy();
      return;
    }
    this.#welcome(socket);
    socket.resume();
  }

  /** Nobody gets through any more, whether connected or still to come. */
  close(): void {
    this.#closed = true;
    for (const socket of [...this.#silent, ...this.#spoken]) socket.destroy();
  }
}
