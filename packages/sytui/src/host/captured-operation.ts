import type { TerminalScreenGeometry } from "./screen.ts";

export type OutputWrite = (bytes: Uint8Array, callback?: WriteCallback) => boolean;
export type CapturedWrite = (...arguments_: unknown[]) => boolean;
export type WriteCallback = (error?: Error) => void;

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

type OutputWriteMethod = (...arguments_: unknown[]) => unknown;

export function createOutputWriter(output: object): OutputWrite {
  const value = Reflect.get(output, "write") as unknown;
  if (!isOutputWriteMethod(value)) throw new TypeError("stdio output must be writable");
  return (bytes: Uint8Array, callback?: WriteCallback): boolean => {
    const result = Reflect.apply(
      value,
      output,
      callback === undefined ? [bytes] : [bytes, callback],
    );
    if (typeof result !== "boolean") {
      throw new TypeError("stdio output write must return boolean");
    }
    return result;
  };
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

export function isOutputWriteMethod(value: unknown): value is OutputWriteMethod {
  return typeof value === "function";
}

export function asOutputError(cause: unknown, fallback: string): Error {
  return cause instanceof Error ? cause : new Error(fallback);
}
