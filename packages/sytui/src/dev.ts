import { startTimer, type Timer } from "./runtime/timers.ts";
import { fireAndReport } from "./runtime/promise-observation.ts";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import { processEnvironment } from "./env/env.ts";
import { snapshotsDiffer, snapshotTree, type TreeSnapshot } from "./dev-scan.ts";
import { isRecord } from "./runtime/guards.ts";

const DEV_USAGE =
  "usage: sytui dev <entry> [--watch <path>]... [-- <app arguments>]\n" +
  "       SYTUI_DEVTOOLS=1 connects react-devtools-core when it is installed";

export class SytuiDevError extends Error {
  constructor(message: string) {
    super(`${message}\n${DEV_USAGE}`);
    this.name = "SytuiDevError";
  }
}

export interface SytuiDevArguments {
  readonly entry: string;
  readonly watch: readonly string[];
  readonly appArguments: readonly string[];
}

export function parseDevArguments(arguments_: readonly string[]): SytuiDevArguments {
  let entry: string | undefined;
  const watchPaths: string[] = [];
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index] ?? "";
    if (argument === "--") {
      if (entry === undefined) throw new SytuiDevError("an entry file is required");
      return {
        entry,
        watch: watchPaths,
        appArguments: arguments_.slice(index + 1),
      };
    }
    if (argument === "--watch") {
      const next = arguments_[index + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new SytuiDevError("--watch requires a path");
      }
      watchPaths.push(next);
      index += 1;
    } else if (argument.startsWith("--")) {
      throw new SytuiDevError(`unknown dev option: ${argument}`);
    } else if (entry === undefined) {
      entry = argument;
    } else {
      throw new SytuiDevError(`unexpected argument: ${argument}`);
    }
  }
  if (entry === undefined) throw new SytuiDevError("an entry file is required");
  return { entry, watch: watchPaths, appArguments: [] };
}

export interface SytuiDevOptions extends SytuiDevArguments {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  /** Receives the app's stdout/stderr instead of inheriting the terminal (tests). */
  readonly onOutput?: (stream: "stdout" | "stderr", chunk: string) => void;
  /** Receives dev-server status lines; defaults to stderr. */
  readonly log?: (line: string) => void;
  /** Called after every (re)start of the app process. */
  readonly onStart?: (child: ChildProcess) => void;
  readonly debounceMs?: number;
}

export interface SytuiDevSession {
  /** Stops the app and watchers; resolves with the exit code of `done`. */
  readonly stop: () => Promise<void>;
  /** Resolves when the app exited by itself or `stop` finished. */
  readonly done: Promise<number>;
}

const OUT_DIRECTORY = ".sytui-dev";
const POLL_MS = 200;
const KILL_GRACE_MS = 3000;
const BUNDLED_EXTENSIONS = new Set([".ts", ".tsx", ".jsx", ".mts", ".cts"]);

interface EsbuildApi {
  readonly build: (options: Record<string, unknown>) => Promise<void>;
}

/** Resolves an optional dependency from `base`; only "not installed" is null, other failures throw. */
function resolveOptional(base: string, name: string): string | null {
  try {
    return createRequire(base).resolve(name);
  } catch (error: unknown) {
    if (isRecord(error) && error.code === "MODULE_NOT_FOUND") return null;
    throw error;
  }
}

async function loadEsbuild(directory: string): Promise<EsbuildApi | null> {
  for (const base of [join(directory, "noop.js"), import.meta.url]) {
    const path = resolveOptional(base, "esbuild");
    if (path === null) continue;
    // Optional, runtime-resolved dependency: esbuild is not a dependency of sytui.
    const loaded: unknown = await import(pathToFileURL(path).href);
    const api = isRecord(loaded) && isRecord(loaded.default) ? loaded.default : loaded;
    if (isRecord(api) && typeof api.build === "function") {
      const build = api.build;
      return {
        build: async (options) => void (await Reflect.apply(build, api, [options])),
      };
    }
  }
  return null;
}

function buildFailureText(cause: unknown): string {
  if (
    typeof cause === "object" &&
    cause !== null &&
    "errors" in cause &&
    Array.isArray(cause.errors)
  ) {
    return cause.errors
      .map((error: unknown) => (isText(error) ? error.text : String(error)))
      .join("; ");
  }
  return String(cause);
}

function isText(value: unknown): value is { readonly text: string } {
  return (
    typeof value === "object" && value !== null && "text" in value && typeof value.text === "string"
  );
}

function devtoolsAvailable(directory: string): boolean {
  return resolveOptional(join(directory, "noop.js"), "react-devtools-core") !== null;
}

const DEVTOOLS_PRELOAD = (
  directory: string,
): string => `import { createRequire } from "node:module";
globalThis.window ??= globalThis;
const require = createRequire(${JSON.stringify(join(directory, "noop.js"))});
const core = require("react-devtools-core");
(core.default ?? core).connectToDevTools();
`;

async function buildEntry(
  entry: string,
  outDirectory: string,
  log: (line: string) => void,
): Promise<string | null> {
  const entryDirectory = dirname(entry);
  const esbuild = await loadEsbuild(entryDirectory);
  if (esbuild === null) {
    log(`sytui dev: ${basename(entry)} needs bundling but esbuild is not installed`);
    return null;
  }
  const outfile = join(outDirectory, `${basename(entry, extname(entry))}.mjs`);
  try {
    await esbuild.build({
      absWorkingDir: entryDirectory,
      entryPoints: [entry],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      packages: "external",
      jsx: "automatic",
      jsxImportSource: "@synthryn/sytui",
      sourcemap: "linked",
      logLevel: "silent",
    });
  } catch (cause: unknown) {
    log(`sytui dev: build failed: ${buildFailureText(cause)}`);
    return null;
  }
  return outfile;
}

class DevRunner {
  readonly done: Promise<number>;
  readonly #options: SytuiDevOptions;
  readonly #cwd: string;
  readonly #env: NodeJS.ProcessEnv;
  readonly #entry: string;
  readonly #outDirectory: string;
  readonly #log: (line: string) => void;
  readonly #roots: string[];
  readonly finish: (code: number) => void;
  #child: ChildProcess | null = null;
  #stopping = false;
  #queue: Promise<void> = Promise.resolve();
  #timer: Timer | undefined;
  #poll: Timer | undefined;
  #snapshot: TreeSnapshot = new Map();

  constructor(options: SytuiDevOptions) {
    this.#options = options;
    this.#cwd = options.cwd ?? process.cwd();
    this.#env = { ...(options.env ?? processEnvironment()), SYTUI_DEV: "1" };
    this.#log = options.log ?? ((line: string) => void process.stderr.write(`${line}\n`));
    this.#entry = resolvePath(this.#cwd, options.entry);
    this.#outDirectory = join(dirname(this.#entry), OUT_DIRECTORY);
    this.#roots = [dirname(this.#entry), ...options.watch.map((p) => resolvePath(this.#cwd, p))];
    const exit = Promise.withResolvers<number>();
    this.done = exit.promise;
    this.finish = exit.resolve;
  }

  begin(): void {
    process.once("SIGINT", this.#onSignal);
    process.once("SIGTERM", this.#onSignal);
    this.#queue = this.#launch();
  }

  /** The baseline snapshot precedes the first spawn, so every later edit is seen. */
  async #launch(): Promise<void> {
    this.#snapshot = await snapshotTree(this.#roots);
    this.#schedulePoll();
    await this.#start();
  }

  #schedulePoll(): void {
    if (this.#stopping) return;
    this.#poll = startTimer(() => {
      fireAndReport(this.#scan(), (cause) => {
        this.#log(`sytui dev: scanning for changes failed: ${String(cause)}`);
        this.#schedulePoll();
      });
    }, POLL_MS);
  }

  async #scan(): Promise<void> {
    const next = await snapshotTree(this.#roots);
    if (this.#stopping) return;
    if (snapshotsDiffer(this.#snapshot, next)) {
      this.#snapshot = next;
      this.#onChange();
    }
    this.#schedulePoll();
  }

  async stop(): Promise<void> {
    if (this.#stopping) return;
    this.#stopping = true;
    process.off("SIGINT", this.#onSignal);
    process.off("SIGTERM", this.#onSignal);
    this.#timer?.cancel();
    this.#poll?.cancel();
    await this.#queue;
    await this.#kill();
    rmSync(this.#outDirectory, { recursive: true, force: true });
  }

  readonly #onSignal = (): void => {
    this.#shutdown(0);
  };

  #shutdown(code: number): void {
    fireAndReport(
      this.stop().then(() => this.finish(code)),
      (cause) => {
        this.#log(`sytui dev: shutdown failed: ${String(cause)}`);
        this.finish(1);
      },
    );
  }

  #onChange(): void {
    this.#timer?.cancel();
    this.#timer = startTimer(() => this.#restart(), this.#options.debounceMs ?? 50);
  }

  #restart(): void {
    this.#queue = this.#restartAfter(this.#queue);
  }

  async #restartAfter(previous: Promise<void>): Promise<void> {
    await previous;
    if (this.#stopping) return;
    await this.#kill();
    if (this.#stopping) return;
    this.#log("sytui dev: change detected, restarting");
    await this.#start();
  }

  async #kill(): Promise<void> {
    const current = this.#child;
    this.#child = null;
    if (current === null || current.exitCode !== null || current.signalCode !== null) return;
    const exited = Promise.withResolvers<void>();
    const force = startTimer(() => current.kill("SIGKILL"), KILL_GRACE_MS);
    current.once("exit", () => {
      force.cancel();
      exited.resolve();
    });
    // SIGTERM lets the app restore the terminal before it exits.
    current.kill("SIGTERM");
    await exited.promise;
  }

  #nodeArguments(): string[] {
    const nodeArguments = ["--enable-source-maps"];
    if (this.#env.SYTUI_DEVTOOLS !== "1") return nodeArguments;
    const directory = dirname(this.#entry);
    if (!devtoolsAvailable(directory)) {
      this.#log("sytui dev: SYTUI_DEVTOOLS=1 but react-devtools-core is not installed; skipping");
      return nodeArguments;
    }
    mkdirSync(this.#outDirectory, { recursive: true });
    const preload = join(this.#outDirectory, "devtools-preload.mjs");
    writeFileSync(preload, DEVTOOLS_PRELOAD(directory));
    return [...nodeArguments, "--import", pathToFileURL(preload).href];
  }

  async #start(): Promise<void> {
    const file = BUNDLED_EXTENSIONS.has(extname(this.#entry))
      ? await buildEntry(this.#entry, this.#outDirectory, this.#log)
      : this.#entry;
    if (this.#stopping) return;
    if (file === null) {
      this.#log("sytui dev: waiting for changes");
      return;
    }
    const sink = this.#options.onOutput;
    const spawned = spawn(
      process.execPath,
      [...this.#nodeArguments(), file, ...this.#options.appArguments],
      {
        cwd: this.#cwd,
        env: this.#env,
        stdio: sink === undefined ? "inherit" : ["inherit", "pipe", "pipe"],
      },
    );
    this.#child = spawned;
    if (sink !== undefined) {
      spawned.stdout?.setEncoding("utf8").on("data", (chunk: string) => sink("stdout", chunk));
      spawned.stderr?.setEncoding("utf8").on("data", (chunk: string) => sink("stderr", chunk));
    }
    this.#options.onStart?.(spawned);
    spawned.once("exit", (code, signal) => this.#onExit(spawned, code, signal));
  }

  #onExit(spawned: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.#child !== spawned || this.#stopping) return;
    // A clean exit or signal (e.g. Ctrl+C handled by the app) ends the session; a crash keeps
    // the watcher alive so the next edit restarts the app.
    if (code === 0 || signal !== null) {
      this.#shutdown(code ?? 0);
      return;
    }
    this.#log(`sytui dev: app exited with code ${String(code)}; waiting for changes`);
  }
}

/** Runs the app, rebuilds on source changes and restarts it; see the getting-started page of the documentation site. */
export function runDev(options: SytuiDevOptions): SytuiDevSession {
  const runner = new DevRunner(options);
  runner.begin();
  return {
    stop: async () => {
      await runner.stop();
      runner.finish(0);
    },
    done: runner.done,
  };
}
