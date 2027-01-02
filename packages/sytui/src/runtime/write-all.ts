import { writeSync } from "node:fs";
import { isatty } from "node:tty";

/** How long a terminal may take nothing before what is left for it is given up. */
const STALL_LIMIT_MS = 500;
/** A terminal took nothing for that long, and has not taken a byte since: do not wait for it again. */
let stalled = false;

/**
 * Write all of `bytes` to a descriptor no stream can be used for, and return how many a terminal
 * that stopped reading did not take. What a closed descriptor refuses has nowhere else to go and is
 * not counted.
 */
export function writeAll(descriptor: number, bytes: Uint8Array): number {
  let waitingSince: number | null = null;
  for (let offset = 0; offset < bytes.byteLength;) {
    try {
      offset += writeSync(descriptor, bytes, offset);
      waitingSince = null;
      stalled = false;
    } catch (cause: unknown) {
      if (!(cause instanceof Error && "code" in cause && cause.code === "EAGAIN")) return 0;
      waitingSince ??= performance.now();
      if (stalled || performance.now() - waitingSince >= STALL_LIMIT_MS) {
        stalled = true;
        return bytes.byteLength - offset;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
    }
  }
  return 0;
}

/**
 * `writeAll` for a process that gives the terminal back. Node makes a terminal's descriptor blocking,
 * and a blocking write to a terminal that stopped reading never returns, so the terminal is not
 * blocking for the length of this write.
 */
export function writeWithoutHanging(descriptor: 1 | 2, bytes: Uint8Array): number {
  // A Windows console takes what it is given. A pipe or a file may belong to a slow reader that
  // wants every byte.
  if (process.platform === "win32" || !isatty(descriptor)) return writeAll(descriptor, bytes);
  // Both streams: descriptor 2 comes back from being held as a copy of descriptor 1, so the handle
  // of `process.stderr` no longer shares its flags.
  const handles = [process.stdout, process.stderr].flatMap((stream) => {
    const handle: unknown = stream.isTTY ? Reflect.get(stream, "_handle") : null;
    return hasSetBlocking(handle) ? [handle] : [];
  });
  for (const handle of handles) handle.setBlocking(false);
  try {
    return writeAll(descriptor, bytes);
  } finally {
    for (const handle of handles) handle.setBlocking(true);
  }
}

function hasSetBlocking(
  handle: unknown,
): handle is { readonly setBlocking: (blocking: boolean) => void } {
  return (
    typeof handle === "object" &&
    handle !== null &&
    "setBlocking" in handle &&
    typeof handle.setBlocking === "function"
  );
}
