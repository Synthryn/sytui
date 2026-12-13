/**
 * The official Tailwind compiler behind the contract records, in-process or on a worker thread.
 * `tailwindcss` is imported on first use, so loading the package stays cheap (D-16) and a
 * precompiled snapshot never pays for it on the main thread.
 */
import { MessageChannel, Worker, type MessagePort } from "node:worker_threads";
import { isRecord } from "../runtime/guards.ts";
import { startImmediate, type Timer } from "../runtime/timers.ts";

/** The in-process compiler: `build` blocks until the sheet is ready. */
export interface SyncOfficial {
  build(candidates: string[]): string;
}

/** A compiler on its own thread: the caller keeps running while it builds. */
export interface AsyncOfficial {
  /**
   * The cumulative sheet once the thread has built `candidates`, with its rule tree in wire form
   * (parsed on the thread, so the caller never parses the sheet); builds answer in call order.
   */
  buildAsync(candidates: string[]): Promise<BuiltSheet>;
  close(): void;
}

export interface BuiltSheet {
  readonly css: string;
  readonly tree: readonly unknown[];
}

export type Official = SyncOfficial | AsyncOfficial;

export function isAsync(official: Official): official is AsyncOfficial {
  return "buildAsync" in official;
}

export async function officialCompiler(source: string): Promise<SyncOfficial> {
  // Runtime-lazy on purpose: a precompiled snapshot never loads tailwindcss on the main thread.
  const { compile } = await import("tailwindcss");
  return compile(source);
}

/**
 * Runs in the worker: loads `tailwindcss`, compiles `source`, then answers every candidate list
 * with the cumulative stylesheet. Requests posted during the boot wait on the port until the
 * listener exists; a boot failure is reported once and fails every request.
 */
const WORKER_SOURCE = `
const { workerData } = require("node:worker_threads");
const { port, tailwind, postcss, source } = workerData;
// The wire form of rule-tree.ts: rules, at-rules and declarations, nothing else.
const wire = (nodes) => {
  const out = [];
  for (const n of nodes) {
    if (n.type === "decl") out.push({ type: "decl", prop: n.prop, value: n.value, important: n.important === true });
    else if (n.type === "rule") out.push({ type: "rule", selector: n.selector, nodes: wire(n.nodes) });
    else if (n.type === "atrule") out.push({ type: "atrule", name: n.name, params: n.params, nodes: wire(n.nodes ?? []) });
  }
  return out;
};
(async () => {
  try {
    const { compile } = await import(tailwind);
    const loaded = await import(postcss);
    const parse = (loaded.default ?? loaded).parse;
    const official = await compile(source);
    port.on("message", (candidates) => {
      try {
        const css = official.build(candidates);
        port.postMessage({ css, tree: wire(parse(css).nodes) });
      } catch (error) {
        port.postMessage({ error: String(error?.stack ?? error) });
      }
    });
  } catch (error) {
    port.postMessage({ boot: true, error: String(error?.stack ?? error) });
  }
})();
`;

interface Reply {
  readonly boot?: true;
  readonly css?: string;
  readonly tree?: readonly unknown[];
  readonly error?: string;
}

function isReply(value: unknown): value is Reply {
  return isRecord(value);
}

interface Waiting {
  readonly resolve: (sheet: BuiltSheet) => void;
  readonly reject: (error: Error) => void;
}

/**
 * A compiler that lives on its own thread and never blocks the caller: style resolution during a
 * commit cannot wait for it, so a class outside the precompiled snapshot is requested here and
 * applied when the reply lands.
 */
class WorkerOfficial implements AsyncOfficial {
  private readonly worker: Worker;
  private readonly port: MessagePort;
  private readonly waiting: Waiting[] = [];
  private failure: Error | undefined;

  constructor(source: string) {
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    this.worker = new Worker(WORKER_SOURCE, {
      eval: true,
      execArgv: [],
      workerData: {
        port: port2,
        tailwind: import.meta.resolve("tailwindcss"),
        postcss: import.meta.resolve("postcss"),
        source,
      },
      transferList: [port2],
    });
    this.port.on("message", (message: unknown) => this.onReply(message));
    // After the listener: adding it refs the port again, which would keep the process alive.
    this.port.unref();
    this.worker.unref();
    this.worker.on("error", (error) => this.fail(error));
    this.worker.on("exit", () => this.fail(new Error("the Tailwind worker exited")));
  }

  private fail(error: Error): void {
    this.failure ??= error;
    for (const { reject } of this.waiting.splice(0)) reject(error);
  }

  private onReply(message: unknown): void {
    if (!isReply(message)) return;
    if (message.boot === true) {
      this.fail(new Error(`the Tailwind worker failed: ${message.error ?? "unknown"}`));
      return;
    }
    const next = this.waiting.shift();
    if (message.css !== undefined && message.tree !== undefined)
      next?.resolve({ css: message.css, tree: message.tree });
    else next?.reject(new Error(`the Tailwind worker failed: ${message.error ?? "no sheet"}`));
  }

  buildAsync(candidates: string[]): Promise<BuiltSheet> {
    if (this.failure !== undefined) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiting.push({ resolve, reject });
      this.port.postMessage(candidates, []);
    });
  }

  close(): void {
    this.port.close();
    void this.worker.terminate();
  }
}

/** Starts the compiler thread; throws where worker threads are unavailable. */
export function workerOfficial(source: string): AsyncOfficial {
  return new WorkerOfficial(source);
}

/**
 * A worker compiler that starts with the first build: a run whose snapshot covers every class never
 * pays for the thread, which holds its own V8 heap and the official compiler (~20 MB). The thread is
 * created on the next turn of the event loop, so the frame that asks for the first build does not
 * spend the few milliseconds it costs; that build waits for it.
 */
export function lazyWorkerOfficial(source: string): AsyncOfficial {
  let worker: AsyncOfficial | undefined;
  let started: Promise<AsyncOfficial> | undefined;
  let closed = false;
  let starting: Timer | undefined;
  let abandon: ((error: Error) => void) | undefined;
  const start = () =>
    new Promise<AsyncOfficial>((resolve, reject) => {
      if (closed) {
        reject(new Error("the Tailwind compiler was closed"));
        return;
      }
      abandon = reject;
      starting = startImmediate(() => {
        abandon = undefined;
        try {
          worker = workerOfficial(source);
          resolve(worker);
        } catch (error: unknown) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
  return {
    buildAsync: (candidates) => (started ??= start()).then((ready) => ready.buildAsync(candidates)),
    close() {
      closed = true;
      starting?.cancel();
      abandon?.(new Error("the Tailwind compiler was closed"));
      worker?.close();
    },
  };
}
