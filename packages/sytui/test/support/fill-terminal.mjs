import { spawnSync } from "node:child_process";
import { closeSync, constants, openSync, writeSync } from "node:fs";

/** A terminal is full to the byte once it refused one this often in a row, this far apart. */
const QUIET_CHECKS = 20;
const CHECK_MS = 10;

/**
 * Fills the output queue of the process's terminal through an independent nonblocking descriptor
 * and returns the bytes it took. A terminal that refuses a large write still takes a short control
 * sequence, so `toTheByte` ends with single bytes: nothing fits afterwards. Linux moves queued
 * output to the other side in the background, so the terminal is full only once it stays so.
 */
export function fillTerminal(toTheByte = false) {
  const name = spawnSync("tty", {
    stdio: ["inherit", "pipe", "ignore"],
    encoding: "utf8",
  }).stdout.trim();
  const descriptor = openSync(name, constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
  const chunk = Buffer.alloc(4096, "x");
  let bytes = 0;
  try {
    for (const piece of toTheByte ? [chunk, chunk.subarray(0, 1)] : [chunk]) {
      for (let refused = 0; refused <= (toTheByte ? QUIET_CHECKS : 0);) {
        try {
          bytes += writeSync(descriptor, piece);
          refused = 0;
          if (bytes > 64 * 1024 * 1024) throw new Error("the terminal output queue never filled");
        } catch (cause) {
          if (cause?.code !== "EAGAIN") throw cause;
          refused += 1;
          if (toTheByte) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, CHECK_MS);
        }
      }
    }
  } finally {
    closeSync(descriptor);
  }
  return bytes;
}
