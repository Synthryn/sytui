import type { TerminalScreenGeometry } from "./screen.ts";

/** One queued write of the captured stream, and the helpers that settle it. */

export type WriteCallback = (error?: Error) => void;

export const MAX_CAPTURED_OUTPUT_BYTES = 4_194_304;
const MAX_CAPTURED_WRITES = 1_024;

/** Refuse a write that would take the queue past its limits. */
export function assertCapacity(writes: number, held: number, bytes: number): void {
  if (writes >= MAX_CAPTURED_WRITES) {
    throw new RangeError("stdio captured output exceeds its write limit");
  }
  if (bytes > MAX_CAPTURED_OUTPUT_BYTES - held) {
    throw new RangeError("stdio captured output exceeds its post-transform byte limit");
  }
}

export interface OutputOperation {
  readonly bytes: Uint8Array;
  readonly callbacks: readonly WriteCallback[];
  readonly capturedBytes: number;
  readonly retainedWrites: number;
  readonly kind: "captured" | "frame" | "control" | "composed";
  /** Requested footer height when the operation was queued; its bytes are laid out for it. */
  readonly footerHeight: number;
  /** Builds the final bytes from the dispatch-time geometry, for operations that move the screen. */
  readonly compose: ((geometry: TerminalScreenGeometry) => Uint8Array) | undefined;
  callbackSettled: boolean;
  returned: boolean;
  drained: boolean;
  done: boolean;
  error: Error | undefined;
  resolve: (() => void) | undefined;
  reject: ((error: Error) => void) | undefined;
}

export function createOperation(
  bytes: Uint8Array,
  callbacks: readonly WriteCallback[],
  capturedBytes: number,
  retainedWrites: number,
  kind: OutputOperation["kind"],
  footerHeight: number,
  compose?: OutputOperation["compose"],
): OutputOperation {
  return {
    bytes,
    callbacks,
    capturedBytes,
    retainedWrites,
    kind,
    footerHeight,
    compose,
    callbackSettled: false,
    returned: false,
    drained: false,
    done: false,
    error: undefined,
    resolve: undefined,
    reject: undefined,
  };
}

export function operationResult(operation: OutputOperation): boolean | Promise<void> {
  if (operation.error !== undefined) throw operation.error;
  if (operation.done) return true;
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  operation.resolve = resolve;
  operation.reject = reject;
  return promise;
}

export function callbackValue(first: unknown, second: unknown): WriteCallback | undefined {
  const callback =
    typeof first === "function" ? first : typeof second === "function" ? second : null;
  if (callback === null) return undefined;
  return (error?: Error): void => {
    Reflect.apply(callback, undefined, error === undefined ? [] : [error]);
  };
}

export function inheritedWrite(output: object): unknown {
  let prototype = Reflect.getPrototypeOf(output);
  while (prototype !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "write");
    if (descriptor !== undefined) return descriptor.value;
    prototype = Reflect.getPrototypeOf(prototype);
  }
  return undefined;
}

export function asOutputError(cause: unknown, fallback: string): Error {
  return cause instanceof Error ? cause : new Error(fallback);
}
