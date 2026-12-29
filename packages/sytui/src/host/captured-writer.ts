import type { WriteCallback } from "./captured-operations.ts";

/** Taking over a stream's `write`, and writing past the capture. */

export type OutputWrite = (bytes: Uint8Array, callback?: WriteCallback) => boolean;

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

/** Refuse to capture a `write` that someone else has already replaced. */
export function assertWriteProvenance(
  output: object,
  observedWriter: unknown,
  prototypeWriter: unknown,
): void {
  if (Reflect.get(output, "write") !== observedWriter) {
    throw new Error("stdio output is already owned or its writer changed before capture");
  }
  if (!isOutputWriteMethod(prototypeWriter)) {
    throw new Error("stdio output capture requires a prototype-provenanced write method");
  }
  const descriptor = Object.getOwnPropertyDescriptor(output, "write");
  if (descriptor !== undefined && descriptor.value !== prototypeWriter) {
    throw new Error("stdio output is already owned or its writer provenance is invalid");
  }
  if (observedWriter !== prototypeWriter) {
    throw new Error("stdio output is already owned or its writer provenance is invalid");
  }
}

/** Stderr joins the captured stream, so that both stay in order above the footer. */
export function captureStderr(write: (...arguments_: unknown[]) => boolean): (() => void) | null {
  if (!process.stderr.isTTY || Object.hasOwn(process.stderr, "write")) return null;
  const stderr = process.stderr;
  Object.defineProperty(stderr, "write", {
    configurable: true,
    writable: true,
    value: write,
  });
  return () => {
    if (Reflect.get(stderr, "write") === write) Reflect.deleteProperty(stderr, "write");
  };
}

type OutputWriteMethod = (...arguments_: unknown[]) => unknown;

function isOutputWriteMethod(value: unknown): value is OutputWriteMethod {
  return typeof value === "function";
}
