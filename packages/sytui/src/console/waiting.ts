import type { NativeSessionHandle } from "../host/index.ts";
import type { ConsoleAppView } from "./port.ts";
import { CONSOLE_VERSION, type InputRecord } from "./schema.ts";

/** What is known of input that waits: how much and how long, never what. */
export class WaitingInput {
  readonly #session: () => NativeSessionHandle | null;
  readonly #unread: ConsoleAppView["waitingInput"];
  readonly #stdin: () => { readonly readableLength: number };
  readonly #wall: () => Date;
  readonly #now: () => number;
  /** Since when each event being handled is here, oldest first. */
  readonly #handling: number[] = [];

  constructor(
    session: () => NativeSessionHandle | null,
    unread: ConsoleAppView["waitingInput"],
    stdin: () => { readonly readableLength: number },
    wall: () => Date,
    now: () => number,
  ) {
    this.#session = session;
    this.#unread = unread;
    this.#stdin = stdin;
    this.#wall = wall;
    this.#now = now;
  }

  handling(since: number): void {
    this.#handling.push(since);
  }

  handled(): void {
    this.#handling.shift();
  }

  read(): InputRecord {
    const unread = this.#unread();
    const oldest = Math.min(this.#handling[0] ?? Infinity, unread?.since ?? Infinity);
    return {
      v: CONSOLE_VERSION,
      type: "input",
      time: this.#wall().toISOString(),
      waitingBytes: unread === null ? null : unread.bytes + this.#stdin().readableLength,
      waitingEvents: this.#events(),
      oldestMs: oldest === Infinity ? null : Math.max(0, Math.round(this.#now() - oldest)),
      held: unread?.held ?? false,
    };
  }

  #events(): number | null {
    try {
      const queued = this.#session()?.pendingInputEvents();
      return queued === undefined ? null : queued + this.#handling.length;
    } catch {
      // The session is closing.
      return null;
    }
  }
}
