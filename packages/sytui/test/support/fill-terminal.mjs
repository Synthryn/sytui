import { spawnSync } from "node:child_process";
import { closeSync, constants, openSync, writeSync } from "node:fs";

/**
 * Fills the output queue of the process's terminal through an independent nonblocking descriptor
 * and returns the bytes it took. A terminal that refuses a large write still takes a short control
 * sequence, so `toTheByte` ends with single bytes: nothing fits afterwards.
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
      try {
        for (;;) {
          bytes += writeSync(descriptor, piece);
          if (bytes > 64 * 1024 * 1024) throw new Error("the terminal output queue never filled");
        }
      } catch (cause) {
        if (cause?.code !== "EAGAIN") throw cause;
      }
    }
  } finally {
    closeSync(descriptor);
  }
  return bytes;
}
