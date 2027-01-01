import type { Socket } from "node:net";
import { quietly } from "./log.ts";
import type { ConsoleClock } from "./log-clock.ts";
import {
  CONSOLE_LIMITS,
  type AnswerRecord,
  type ConsoleQuery,
  type ConsoleRecord,
  type ConsoleRequest,
  type FailureRecord,
  type HelloRecord,
} from "./schema.ts";
import { failure, readRequest } from "./server-request.ts";
import { lineOf, Viewer } from "./server-viewer.ts";

/** What the app answers with. Each is read in one go, without waiting, and no further than wanted. */
export interface ConsoleAnswers {
  hello(): HelloRecord;
  read(request: ConsoleRequest): Iterable<AnswerRecord>;
  /** Calls `ready` once all that was printed until now can be read. */
  whenReadable(ready: () => void): void;
  follow(query: ConsoleQuery, listener: (record: ConsoleRecord) => void): () => void;
}

/** Connections that have not asked yet; a viewer that looks who is there leaves without asking. */
const MOST_SILENT = 16;

/**
 * Reads on without looking at it: only so is the end of the viewer heard. With a listener, so that
 * nothing is stored: a full store stops the reading for a moment, and on Windows Node can then wait
 * for ever in a call that blocks the app. Who sends on and on is let go.
 */
function ignoreRest(socket: Socket): void {
  let bytes = 0;
  socket.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > CONSOLE_LIMITS.requestBytes) socket.destroy();
  });
}

/** Answers viewers. It reads the app and never changes it. */
export class ConsoleServer {
  readonly #answers: ConsoleAnswers;
  readonly #clock: ConsoleClock;
  readonly #silent = new Set<Socket>();
  /** Followers stay as long as they like, so they have places of their own. */
  readonly #followers = new Set<Viewer>();
  readonly #readers = new Set<Viewer>();

  constructor(answers: ConsoleAnswers, clock: ConsoleClock) {
    this.#answers = answers;
    this.#clock = clock;
  }

  readonly welcome = (socket: Socket): void => {
    socket.unref();
    // A viewer that leaves in the middle is no event for the app.
    socket.on("error", () => undefined);
    if (this.#silent.size >= MOST_SILENT) {
      socket.destroy();
      return;
    }
    this.#silent.add(socket);
    const silence = this.#clock.after(CONSOLE_LIMITS.slowReaderMs, () => socket.destroy());
    const asked = (request: ConsoleRequest | FailureRecord): void => {
      silence.cancel();
      socket.off("data", read);
      ignoreRest(socket);
      this.#silent.delete(socket);
      quietly(() => this.#serve(socket, request));
    };
    let head = Buffer.alloc(0);
    const read = (chunk: Buffer): void => {
      const end = chunk.indexOf("\n");
      const room = CONSOLE_LIMITS.requestBytes - head.length;
      if ((end < 0 ? chunk.length : end) > room) {
        asked(failure("request", `a request has at most ${CONSOLE_LIMITS.requestBytes} bytes`));
        return;
      }
      head = Buffer.concat([head, end < 0 ? chunk : chunk.subarray(0, end)]);
      if (end >= 0) asked(readRequest(head.toString("utf8")));
    };
    socket.on("data", read);
    socket.once("close", () => {
      silence.cancel();
      this.#silent.delete(socket);
    });
    socket.once("end", () => {
      if (this.#silent.has(socket)) socket.destroy();
    });
  };

  /** Everybody gets what is queued for them, and no more. */
  close(): void {
    for (const socket of this.#silent) socket.destroy();
    for (const viewer of [...this.#readers, ...this.#followers]) viewer.end();
  }

  #serve(socket: Socket, request: ConsoleRequest | FailureRecord): void {
    const viewer = new Viewer(socket, this.#clock);
    const refuse = (record: FailureRecord): void => {
      viewer.answer([lineOf(record)]);
      viewer.end();
    };
    if ("reason" in request) {
      refuse(request);
      return;
    }
    const follows = request.kind === "console" && request.follow;
    const places = follows ? this.#followers : this.#readers;
    const most = follows ? CONSOLE_LIMITS.followers : CONSOLE_LIMITS.viewers;
    if (places.size >= most) {
      const what = follows ? "follow" : "read";
      refuse(failure("too-many-viewers", `${most} others ${what} this app already`));
      return;
    }
    places.add(viewer);
    socket.once("close", () => places.delete(viewer));
    const answer = (): void => {
      if (socket.destroyed) return;
      try {
        const lines = this.#linesFor(request);
        if (lines === null) {
          refuse(failure("too-large", "the answer is too large: ask for less, with --limit"));
          return;
        }
        viewer.answer(lines);
      } catch {
        refuse(failure("failed", "the app could not read this of itself"));
        return;
      }
      if (request.kind !== "console" || !request.follow) {
        viewer.end();
        return;
      }
      const stop = this.#answers.follow(request, (record) => viewer.push(record));
      socket.once("close", stop);
      socket.once("end", () => socket.destroy());
      if (socket.readableEnded) socket.destroy();
    };
    if (request.kind === "console") this.#answers.whenReadable(() => quietly(answer));
    else answer();
  }

  /** Null when they are more than one answer may hold. */
  #linesFor(request: ConsoleRequest): string[] | null {
    const lines = [lineOf(this.#answers.hello())];
    let bytes = 0;
    for (const record of this.#answers.read(request)) {
      const line = lineOf(record);
      bytes += Buffer.byteLength(line);
      if (bytes > CONSOLE_LIMITS.answerBytes) return null;
      lines.push(line);
    }
    return lines;
  }
}
