/**
 * The official Tailwind compiler behind the contract records, in-process or on a worker thread.
 * `tailwindcss` is imported on first use, so loading the package stays cheap (D-16) and a
 * precompiled snapshot never pays for it on the main thread.
 */
import {
  MessageChannel,
  receiveMessageOnPort,
  Worker,
  type MessagePort,
} from "node:worker_threads";
import { logSuppressedFailure } from "../core/logging.ts";
import { isRecord } from "../runtime/guards.ts";
import { startImmediate } from "../runtime/timers.ts";

export interface Official {
  build(candidates: string[]): string;
  /** Releases a worker; a no-op for the in-process compiler. */
  close?(): void;
}

export async function officialCompiler(source: string): Promise<Official> {
  // Runtime-lazy on purpose: a precompiled snapshot never loads tailwindcss on the main thread.
  const { compile } = await import("tailwindcss");
  return compile(source);
}

/** Longest the main thread waits for the worker, covering its boot (import + compile) and a build. */
const WAIT_MS = 30_000;

/**
 * Runs in the worker: loads `tailwindcss`, compiles `source`, then answers every candidate list
 * with the cumulative stylesheet. Each reply is posted before the counter is bumped so the
 * waiting main thread never sleeps past a message that is already queued.
 */
const WORKER_SOURCE = `
const { workerData } = require("node:worker_threads");
const { port, signal, tailwind, source } = workerData;
const answer = (message) => {
  port.postMessage(message);
  Atomics.add(signal, 0, 1);
  Atomics.notify(signal, 0);
};
(async () => {
  try {
    const { compile } = await import(tailwind);
    const official = await compile(source);
    port.on("message", (candidates) => {
      try {
        answer({ css: official.build(candidates) });
      } catch (error) {
        answer({ error: String(error?.stack ?? error) });
      }
    });
    answer({ ready: true });
  } catch (error) {
    answer({ error: String(error?.stack ?? error) });
  }
})();
`;

interface Reply {
  readonly ready?: true;
  readonly css?: string;
  readonly error?: string;
}

function isReply(value: unknown): value is Reply {
  return isRecord(value);
}

/**
 * A compiler that lives on its own thread. The thread boots in the background, so the main thread
 * only waits (synchronously, because style resolution during a commit cannot be asynchronous)
 * when a class outside the precompiled snapshot arrives before the boot finished.
 */
class WorkerOfficial implements Official {
  private readonly worker: Worker;
  private readonly port: MessagePort;
  private readonly signal: Int32Array;
  private booted = false;

  constructor(source: string) {
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    this.signal = new Int32Array(new SharedArrayBuffer(4));
    this.worker = new Worker(WORKER_SOURCE, {
      eval: true,
      execArgv: [],
      workerData: {
        port: port2,
        signal: this.signal,
        tailwind: import.meta.resolve("tailwindcss"),
        source,
      },
      transferList: [port2],
    });
    this.worker.unref();
    this.worker.on("error", () => undefined); // surfaced by the next `build` through its reply timeout
  }

  private next(): Reply {
    const deadline = performance.now() + WAIT_MS;
    for (;;) {
      const seen = Atomics.load(this.signal, 0);
      const received: unknown = receiveMessageOnPort(this.port)?.message;
      if (isReply(received)) return received;
      const left = deadline - performance.now();
      if (left <= 0 || Atomics.wait(this.signal, 0, seen, left) === "timed-out") {
        throw new Error("the Tailwind worker did not answer in time");
      }
    }
  }

  private expect(): Reply {
    const reply = this.next();
    if (reply.error !== undefined) throw new Error(`the Tailwind worker failed: ${reply.error}`);
    return reply;
  }

  build(candidates: string[]): string {
    if (!this.booted) {
      this.expect();
      this.booted = true;
    }
    this.port.postMessage(candidates, []);
    const { css } = this.expect();
    if (css === undefined) throw new Error("the Tailwind worker sent an unexpected reply");
    return css;
  }

  close(): void {
    this.port.close();
    void this.worker.terminate();
  }
}

/** Starts the compiler thread; throws where worker threads are unavailable. */
export function workerOfficial(source: string): Official {
  return new WorkerOfficial(source);
}

/**
 * A worker compiler that starts on the next turn of the event loop, or at the first build if that
 * comes sooner: creating the thread costs a few milliseconds, which a start that never builds
 * (a snapshot covers its classes) should not spend before its first frame.
 */
export function deferredWorkerOfficial(source: string): Official {
  let worker: Official | undefined;
  let closed = false;
  const start = (): Official => (worker ??= workerOfficial(source));
  const starting = startImmediate(() => {
    if (closed) return;
    try {
      start();
    } catch (error: unknown) {
      // The first build starts it again and reports the failure to its caller.
      logSuppressedFailure("sytui.tailwind.worker-start-failed", error);
    }
  });
  return {
    build: (candidates) => start().build(candidates),
    close() {
      closed = true;
      starting.cancel();
      worker?.close?.();
    },
  };
}
