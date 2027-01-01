// Loaded into the measured app: on SIGUSR2 it collects garbage and appends what V8 still holds.
import { appendFileSync } from "node:fs";

process.on("SIGUSR2", () => {
  // The second pass frees what the finalizers of the first one let go.
  globalThis.gc();
  setImmediate(() => {
    globalThis.gc();
    const { heapUsed, external, rss } = process.memoryUsage();
    appendFileSync(
      process.env.SYTUI_BENCH_HEAP,
      `${JSON.stringify({ at: Date.now(), heap: heapUsed, external, rss })}\n`,
    );
  });
});
