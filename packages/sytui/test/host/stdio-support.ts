import { EventEmitter } from "node:events";

import {
  type NodeTerminalHandleReadResult,
  type StdioInputStream,
  type StdioOutputStream,
  type StdioProcessSignal,
} from "../../src/host/index.ts";
import { RegionSafeOutput } from "../../src/host/region-safe-output.ts";
import { inputArrivalRanges } from "../../src/host/stdio-utils.ts";

export const OPEN_PLAN = {
  kind: "open-posix-tty",
  revision: "0.1",
  routeId: "stdio-route",
  routeGeneration: "1",
  profile: { kind: "posix-tty", revision: "0.1", terminfoProfile: "xterm-256color" },
} as const;

export const CLOSE_PLAN = {
  kind: "close-posix-tty-handle",
  revision: "0.1",
  routeId: "stdio-route",
  routeGeneration: "1",
} as const;

export const PLAIN_OPEN_PLAN = {
  kind: "open-plain",
  revision: "0.1",
  routeId: "stdio-route",
  routeGeneration: "1",
  profile: { kind: "plain", revision: "0.1" },
} as const;

export const PLAIN_CLOSE_PLAN = {
  kind: "close-plain-handle",
  revision: "0.1",
  routeId: "stdio-route",
  routeGeneration: "1",
} as const;

export const MAX_INPUT_CHUNK_BYTES = 65_536;

export const MAX_QUEUED_INPUT_BYTES = 4_194_304;

export const REPLACEMENT_WRITE = (): boolean => true;

export class FakeInput extends EventEmitter implements StdioInputStream {
  columns = 70;
  isTTY = true;
  failPause = false;
  failRawRestore = false;
  failResume = false;
  removeFailures = new Set<string>();
  removeAttempts: string[] = [];
  isRaw = false;
  paused = true;
  pauseCalls = 0;
  resumeCalls = 0;
  rawCalls: boolean[] = [];
  rows = 20;

  pause(): this {
    this.pauseCalls += 1;
    if (this.failPause) throw new Error("pause failed");
    this.paused = true;
    return this;
  }

  resume(): this {
    this.resumeCalls += 1;
    if (this.failResume) throw new Error("resume failed");
    this.paused = false;
    return this;
  }

  isPaused(): boolean {
    return this.paused;
  }

  setRawMode(enabled: boolean): this {
    this.rawCalls.push(enabled);
    if (!enabled && this.failRawRestore) throw new Error("raw restore failed");
    this.isRaw = enabled;
    return this;
  }

  override removeListener(event: string, listener: (...arguments_: unknown[]) => void): this {
    this.removeAttempts.push(event);
    if (this.removeFailures.has(event)) throw new Error(`detach ${event} failed`);
    return super.removeListener(event, listener);
  }
}

export class FakeOutput extends EventEmitter implements StdioOutputStream {
  isTTY = true;
  columns = 100;
  rows = 40;
  blockWrites = false;
  failWrites = false;
  writes: Uint8Array[] = [];

  write(
    bytes: Uint8Array | string,
    encodingOrCallback?: string | (() => void),
    callback?: () => void,
  ): boolean {
    if (this.failWrites) throw new Error("mode disable failed");
    this.writes.push(typeof bytes === "string" ? textBytes(bytes) : Uint8Array.from(bytes));
    (typeof encodingOrCallback === "function" ? encodingOrCallback : callback)?.();
    if (this.blockWrites && this.emitDrainDuringWrite) this.emit("drain");
    return !this.blockWrites;
  }

  emitDrainDuringWrite = false;
}

export class DelayedOutput extends FakeOutput {
  readonly completions: ((error?: Error) => void)[] = [];

  override write(
    bytes: Uint8Array | string,
    encodingOrCallback?: string | ((error?: Error) => void),
    callback?: (error?: Error) => void,
  ): boolean {
    const completion = typeof encodingOrCallback === "function" ? encodingOrCallback : callback;
    if (completion !== undefined) this.completions.push(completion);
    return super.write(bytes);
  }

  async settle(cause?: Error): Promise<void> {
    const completion = this.completions.shift();
    if (completion === undefined) throw new Error("missing output completion");
    completion(cause);
    await Promise.resolve();
  }
}

export class SynchronousErrorOutput extends EventEmitter implements StdioOutputStream {
  readonly failure = new Error("synchronous stdout failure");

  write(_bytes: Uint8Array): boolean {
    this.emit("error", this.failure);
    return true;
  }
}

export class OpeningErrorOutput extends EventEmitter implements StdioOutputStream {
  columns = 100;
  isTTY = true;
  rows = 40;
  writes: Uint8Array[] = [];
  #failed = false;

  write(bytes: Uint8Array): boolean {
    this.writes.push(Uint8Array.from(bytes));
    if (!this.#failed) {
      this.#failed = true;
      this.emit("error", new Error("open output failed"));
    }
    return true;
  }
}

export class FakeSignalSource {
  readonly #listeners = new Set<() => void>();
  readonly supportedSignals = ["SIGINT", "SIGHUP", "SIGQUIT"] as const;
  failRemove = false;

  on(_event: StdioProcessSignal, listener: () => void): void {
    this.#listeners.add(listener);
  }

  removeListener(_event: StdioProcessSignal, listener: () => void): void {
    if (this.failRemove) throw new Error("signal detach failed");
    this.#listeners.delete(listener);
  }

  emit(_signal: StdioProcessSignal = "SIGINT"): void {
    for (const listener of this.#listeners) listener();
  }

  get listenerAttached(): boolean {
    return this.#listeners.size > 0;
  }

  listenerCount(): number {
    return this.#listeners.size;
  }
}

export class FakeResizeSource {
  columns = 132;
  rows = 44;
  readonly #listeners = new Set<(...arguments_: unknown[]) => void>();

  on(_event: "SIGWINCH", listener: (...arguments_: unknown[]) => void): this {
    this.#listeners.add(listener);
    return this;
  }

  removeListener(_event: "SIGWINCH", listener: (...arguments_: unknown[]) => void): this {
    this.#listeners.delete(listener);
    return this;
  }

  emit(...arguments_: readonly unknown[]): void {
    for (const listener of this.#listeners) listener(...arguments_);
  }

  listenerCount(): number {
    return this.#listeners.size;
  }
}

export class FakeJobControlSource {
  readonly #listeners = new Map<string, Set<() => void>>();

  on(event: string, listener: () => void): void {
    const listeners = this.#listeners.get(event) ?? new Set<() => void>();
    listeners.add(listener);
    this.#listeners.set(event, listeners);
  }

  removeListener(event: string, listener: () => void): void {
    this.#listeners.get(event)?.delete(listener);
  }

  emit(event: string): void {
    for (const listener of this.#listeners.get(event) ?? []) listener();
  }
}

export function textBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

export function concatTestBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const length = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

export function transformAtSplit(bytes: Uint8Array, splitAt: number): Uint8Array {
  const parser = new RegionSafeOutput();
  const maxBytes = Math.max(bytes.byteLength + 3, 3);
  return concatTestBytes([
    parser.transform(bytes.subarray(0, splitAt), null, maxBytes),
    parser.transform(bytes.subarray(splitAt), null, maxBytes),
    parser.finish(maxBytes),
  ]);
}

export function transformBytewise(bytes: Uint8Array): Uint8Array {
  const parser = new RegionSafeOutput();
  const maxBytes = Math.max(bytes.byteLength + 3, 3);
  const output = Array.from(bytes, (byte) => parser.transform(Uint8Array.of(byte), null, maxBytes));
  output.push(parser.finish(maxBytes));
  return concatTestBytes(output);
}

export function inputArrivalAt(input: Uint8Array, offset: number): bigint | undefined {
  return inputArrivalRanges(input).find((range) => range.start <= offset && offset < range.end)
    ?.sequenceStartArrival;
}

export function requireInputBytes(result: NodeTerminalHandleReadResult): Uint8Array {
  if (result.outcome !== "input" || typeof result.input === "string") {
    throw new Error("expected a bounded byte input result");
  }
  return result.input;
}

/** Reads until `count` input bytes arrived or a read is not byte input. */
export async function readInputBytes(
  handle: { read(): Promise<unknown> },
  count: number,
): Promise<number[]> {
  const received: number[] = [];
  while (received.length < count) {
    const result = await handle.read();
    const input: unknown =
      typeof result === "object" && result !== null ? Reflect.get(result, "input") : undefined;
    if (!(input instanceof Uint8Array)) return received;
    received.push(...input);
  }
  return received;
}
