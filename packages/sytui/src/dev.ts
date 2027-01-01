import { startTimer, type Timer } from "./runtime/timers.ts";
import { fireAndReport } from "./runtime/promise-observation.ts";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import * as nodeModule from "node:module";
import { basename, dirname, extname, join, relative, resolve as resolvePath, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { processEnvironment } from "./env/env.ts";
import { changedPaths, snapshotTree, type TreeSnapshot } from "./dev-scan.ts";
import type { DevChildMessage, DevParentMessage } from "./dev-child.ts";
import { isRecord } from "./runtime/guards.ts";

const DEV_USAGE =
  "usage: sytui dev <entry> [--watch <path>]... [--inspect[=<port>]] [--no-console] [-- <app arguments>]\n" +
  "       sytui console and its sister commands can read the app; --no-console turns that off\n" +
  "       With react-refresh and oxc-transform installed, a save keeps the app's state.\n" +
  "       SYTUI_DEVTOOLS=1 (or a port) connects react-devtools-core when it is installed";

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
  /** Node's `--inspect` flag, for the app process only. */
  readonly inspect?: string;
  /** False: `sytui console` and its sister commands cannot read the app. */
  readonly console?: false;
}

export function parseDevArguments(arguments_: readonly string[]): SytuiDevArguments {
  let entry: string | undefined;
  const watchPaths: string[] = [];
  let inspect: { inspect: string } | undefined;
  let silent: { console: false } | undefined;
  for (let index = 0; index < arguments_.length; index += 1) {
    const argument = arguments_[index] ?? "";
    if (argument === "--") {
      if (entry === undefined) throw new SytuiDevError("an entry file is required");
      return {
        entry,
        watch: watchPaths,
        appArguments: arguments_.slice(index + 1),
        ...inspect,
        ...silent,
      };
    }
    if (argument === "--watch") {
      const next = arguments_[index + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new SytuiDevError("--watch requires a path");
      }
      watchPaths.push(next);
      index += 1;
    } else if (/^--inspect(?:=.+)?$/u.test(argument)) {
      inspect = { inspect: argument };
    } else if (argument === "--no-console") {
      silent = { console: false };
    } else if (argument.startsWith("--")) {
      throw new SytuiDevError(`unknown dev option: ${argument}`);
    } else if (entry === undefined) {
      entry = argument;
    } else {
      throw new SytuiDevError(`unexpected argument: ${argument}`);
    }
  }
  if (entry === undefined) throw new SytuiDevError("an entry file is required");
  return { entry, watch: watchPaths, appArguments: [], ...inspect, ...silent };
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

export const OUT_DIRECTORY = ".sytui-dev";
// SIGHUP: a closed terminal must still remove the output directory and stop the app.
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
// Comparable with file modification times.
const wallClock = (): number => performance.timeOrigin + performance.now();
const POLL_MS = 200;
const KILL_GRACE_MS = 3000;
const BUNDLED_EXTENSIONS = new Set([".ts", ".tsx", ".jsx", ".mts", ".cts"]);
// A change to anything else beside the entry is data the app wrote, not source.
const SOURCE_EXTENSIONS = new Set([...BUNDLED_EXTENSIONS, ".js", ".mjs", ".cjs"]);

interface EsbuildApi {
  readonly build: (options: Record<string, unknown>) => Promise<unknown>;
}

/** Resolves an optional dependency from `base`; only "not installed" is null, other failures throw. */
function resolveOptional(base: string, name: string): string | null {
  try {
    return nodeModule.createRequire(base).resolve(name);
  } catch (error: unknown) {
    if (isRecord(error) && error.code === "MODULE_NOT_FOUND") return null;
    throw error;
  }
}

async function loadEsbuild(directory: string): Promise<EsbuildApi | null> {
  for (const base of [join(directory, "noop.js"), import.meta.url]) {
    const path = resolveOptional(base, "esbuild");
    if (path === null) continue;
    const loaded: unknown = await import(pathToFileURL(path).href);
    const api = isRecord(loaded) && isRecord(loaded.default) ? loaded.default : loaded;
    if (isRecord(api) && typeof api.build === "function") {
      const build = api.build;
      return {
        build: async (options): Promise<unknown> => await Reflect.apply(build, api, [options]),
      };
    }
  }
  return null;
}

function buildFailureText(cause: unknown): string {
  if (!isRecord(cause) || !Array.isArray(cause.errors)) return String(cause);
  return cause.errors
    .map((error: unknown) => {
      if (!isRecord(error) || typeof error.text !== "string") return String(error);
      const at = error.location;
      if (!isRecord(at)) return error.text;
      const column = typeof at.column === "number" ? at.column + 1 : 1;
      return `${String(at.file)}:${String(at.line)}:${String(column)}: ${error.text}\n  ${String(at.lineText)}\n  ${" ".repeat(column - 1)}^`;
    })
    .join("\n");
}

const DEVTOOLS_PRELOAD = (
  directory: string,
  port: number | undefined,
): string => `import { createRequire } from "node:module";
globalThis.window ??= globalThis;
globalThis.self ??= globalThis;
try {
  const require = createRequire(${JSON.stringify(join(directory, "noop.js"))});
  const core = require("react-devtools-core");
  const devtools = core.default ?? core;
  devtools.initialize?.();
  devtools.connectToDevTools(${port === undefined ? "" : JSON.stringify({ port })});
} catch (error) {
  process.stderr.write("sytui dev: React DevTools did not start: " + String(error) + "\\n");
}
`;

interface BuiltApp {
  /** The file Node runs. */
  readonly file: string;
  /** The source files it was built from; null when it was not bundled. */
  readonly inputs: readonly string[] | null;
}

/** Bundles TypeScript entries with esbuild; a string is why that failed. */
export async function buildEntry(
  entry: string,
  outDirectory: string,
  options: { readonly sourceMeta?: boolean } = {},
): Promise<BuiltApp | string> {
  const entryDirectory = dirname(entry);
  const esbuild = await loadEsbuild(entryDirectory);
  if (esbuild === null) return `${basename(entry)} needs bundling but esbuild is not installed`;
  const outfile = join(outDirectory, `${basename(entry, extname(entry))}.mjs`);
  let result: unknown;
  try {
    result = await esbuild.build({
      absWorkingDir: entryDirectory,
      entryPoints: [entry],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      packages: "external",
      // By name too: a workspace's `paths` would otherwise inline the framework.
      external: ["@synthryn/sytui", "@synthryn/sytui/*"],
      jsx: "automatic",
      jsxImportSource: "@synthryn/sytui",
      sourcemap: "linked",
      metafile: true,
      logLevel: "silent",
      ...(options.sourceMeta === true ? sourceMeta() : {}),
    });
  } catch (cause: unknown) {
    return `build failed: ${buildFailureText(cause)}`;
  }
  const metafile = isRecord(result) && isRecord(result.metafile) ? result.metafile : undefined;
  const inputs = isRecord(metafile?.inputs) ? Object.keys(metafile.inputs) : [entry];
  return { file: outfile, inputs: inputs.map((input) => resolvePath(entryDirectory, input)) };
}

const META_NAMES = {
  "import.meta.url": "__sytuiMetaUrl",
  "import.meta.dirname": "__sytuiMetaDirname",
  "import.meta.filename": "__sytuiMetaFilename",
};

/** esbuild options under which every source keeps its own `import.meta`, not the bundle's. */
function sourceMeta() {
  return {
    define: META_NAMES,
    plugins: [
      {
        name: "sytui-source-meta",
        setup: (build: SourceLoads) =>
          // esbuild reads the filter as a Go expression, which has no `u` flag.
          build.onLoad({ filter: /\.[mc]?[jt]sx?$/ }, async ({ path }) => {
            const source = await readFile(path, "utf8");
            if (!source.includes("import.meta")) return undefined;
            const values = [pathToFileURL(path).href, dirname(path), path];
            const declared = Object.values(META_NAMES)
              .map((name, index) => `${name}=${JSON.stringify(values[index])}`)
              .join(",");
            // On the first line, so that the other lines keep their numbers; after a `#!` line.
            const at = source.startsWith("#!") ? source.indexOf("\n") + 1 : 0;
            const extension = extname(path).slice(1);
            return {
              contents: `${source.slice(0, at)}const ${declared};${source.slice(at)}`,
              loader: extension.endsWith("sx") ? extension : extension.endsWith("ts") ? "ts" : "js",
            };
          }),
      },
    ],
  };
}

interface SourceLoads {
  readonly onLoad: (
    options: { readonly filter: RegExp },
    load: (args: {
      readonly path: string;
    }) => Promise<{ readonly contents: string; readonly loader: string } | undefined>,
  ) => void;
}

/** True when the project installed what Fast Refresh needs and Node can hook module loading. */
function refreshAvailable(entry: string): boolean {
  const base = join(dirname(entry), "noop.js");
  return (
    typeof nodeModule.registerHooks === "function" &&
    resolveOptional(base, "react-refresh/runtime") !== null &&
    resolveOptional(base, "oxc-transform") !== null
  );
}

class DevRunner {
  readonly done: Promise<number>;
  readonly #options: SytuiDevOptions;
  readonly #cwd: string;
  readonly #env: NodeJS.ProcessEnv;
  readonly #entry: string;
  readonly #outDirectory: string;
  readonly #log: (line: string) => void;
  readonly #watch: readonly string[];
  readonly #refresh: boolean;
  readonly finish: (code: number) => void;
  #child: ChildProcess | null = null;
  #stopping = false;
  #queue: Promise<void> = Promise.resolve();
  #timer: Timer | undefined;
  #poll: Timer | undefined;
  #snapshot: TreeSnapshot = new Map();
  #roots: readonly string[];
  /** The files the running app was built from, or has loaded under Fast Refresh. */
  readonly #sources = new Set<string>();
  readonly #pending = new Set<string>();

  constructor(options: SytuiDevOptions) {
    this.#options = options;
    this.#cwd = options.cwd ?? process.cwd();
    this.#env = { ...(options.env ?? processEnvironment()), SYTUI_DEV: "1" };
    if (options.console === false) this.#env.SYTUI_CONSOLE = "0";
    else this.#env.SYTUI_CONSOLE ??= "1";
    this.#log = options.log ?? ((line: string) => void process.stderr.write(`${line}\n`));
    this.#entry = resolvePath(this.#cwd, options.entry);
    this.#outDirectory = join(dirname(this.#entry), OUT_DIRECTORY);
    this.#watch = options.watch.map((path) => resolvePath(this.#cwd, path));
    this.#refresh = BUNDLED_EXTENSIONS.has(extname(this.#entry)) && refreshAvailable(this.#entry);
    // Refresh and DevTools need React's development build.
    if (this.#refresh) this.#env.NODE_ENV ??= "development";
    this.#roots = [dirname(this.#entry), ...this.#watch];
    const exit = Promise.withResolvers<number>();
    this.done = exit.promise;
    this.finish = exit.resolve;
  }

  begin(): void {
    for (const signal of STOP_SIGNALS) process.once(signal, this.#onSignal);
    this.#queue = this.#launch();
  }

  /** The baseline snapshot precedes the first build, so every later edit is seen. */
  async #launch(): Promise<void> {
    this.#snapshot = await snapshotTree(this.#roots);
    if (!this.#refresh && BUNDLED_EXTENSIONS.has(extname(this.#entry))) {
      this.#log(
        "sytui dev: restarting on each change; install react-refresh and oxc-transform to keep state",
      );
    }
    this.#schedulePoll();
    await this.#restart();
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
    const roots = this.#roots;
    const next = await snapshotTree(roots);
    if (this.#stopping) return;
    // The roots moved while this scan ran; its file list is for the old ones.
    if (roots === this.#roots) {
      const changed = changedPaths(this.#snapshot, next).filter((path) => this.#matters(path));
      this.#snapshot = next;
      if (changed.length > 0) this.#onChange(changed);
    }
    this.#schedulePoll();
  }

  #matters(path: string): boolean {
    return (
      this.#sources.has(path) ||
      SOURCE_EXTENSIONS.has(extname(path)) ||
      this.#watch.some((root) => path === root || path.startsWith(root + sep))
    );
  }

  /** Scan `roots` from now on. A file written since `since` counts as a change. */
  async #rebase(roots: readonly string[], since: number): Promise<void> {
    this.#roots = roots;
    const fresh = new Map(await snapshotTree(roots));
    for (const [path, token] of fresh) {
      const known = this.#snapshot.get(path);
      if (known !== undefined) fresh.set(path, known);
      else if (Number(token.split(":")[0]) >= since) fresh.set(path, "");
    }
    this.#snapshot = fresh;
  }

  async stop(): Promise<void> {
    if (this.#stopping) return;
    this.#stopping = true;
    for (const signal of STOP_SIGNALS) process.off(signal, this.#onSignal);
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

  #onChange(changed: readonly string[]): void {
    for (const path of changed) this.#pending.add(path);
    this.#timer?.cancel();
    this.#timer = startTimer(() => {
      const paths = [...this.#pending];
      this.#pending.clear();
      this.#queue = this.#applyAfter(this.#queue, paths);
    }, this.#options.debounceMs ?? 50);
  }

  async #applyAfter(previous: Promise<void>, paths: readonly string[]): Promise<void> {
    await previous;
    if (this.#stopping) return;
    // Loaded modules are refreshed in place; anything else needs a new process.
    if (this.#refresh && paths.every((path) => this.#sources.has(path))) {
      if (this.#tell({ type: "update", paths })) return;
    }
    await this.#restart();
  }

  /** False when no app is there to hear it. */
  #tell(message: DevParentMessage): boolean {
    const child = this.#child;
    if (child === null || !child.connected || child.exitCode !== null) return false;
    child.send(message);
    return true;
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
    // A 4 MB young generation keeps a UI app's heap small; released apps set it on their first line.
    const nodeArguments = ["--enable-source-maps", "--max-semi-space-size=4"];
    if (this.#options.inspect !== undefined) nodeArguments.push(this.#options.inspect);
    const devtools = this.#devtoolsPreload();
    if (devtools !== null) nodeArguments.push("--import", devtools);
    // After DevTools, so Fast Refresh wraps its hook. The extension follows this file's own.
    const preload = new URL(
      import.meta.url.endsWith(".ts") ? "./dev-child.ts" : "./dev-child.js",
      import.meta.url,
    );
    if (this.#refresh) preload.searchParams.set("refresh", this.#entry);
    nodeArguments.push("--import", preload.href);
    return nodeArguments;
  }

  #devtoolsPreload(): string | null {
    const setting = Number(this.#env.SYTUI_DEVTOOLS);
    if (!Number.isInteger(setting) || setting < 1) return null;
    const directory = dirname(this.#entry);
    if (resolveOptional(join(directory, "noop.js"), "react-devtools-core") === null) {
      this.#log("sytui dev: SYTUI_DEVTOOLS is set but react-devtools-core is not installed");
      return null;
    }
    mkdirSync(this.#outDirectory, { recursive: true });
    const preload = join(this.#outDirectory, "devtools-preload.mjs");
    writeFileSync(preload, DEVTOOLS_PRELOAD(directory, setting === 1 ? undefined : setting));
    return pathToFileURL(preload).href;
  }

  /** Build first: a failed build leaves the running app alone. */
  async #restart(): Promise<void> {
    const since = wallClock();
    const bundled = !this.#refresh && BUNDLED_EXTENSIONS.has(extname(this.#entry));
    const built = bundled
      ? await buildEntry(this.#entry, this.#outDirectory)
      : { file: this.#entry, inputs: null };
    if (this.#stopping) return;
    if (typeof built === "string") {
      // The fix may be a file the last build never read.
      await this.#rebase([dirname(this.#entry), ...this.#watch, ...this.#sources], since);
      // Writing to the terminal would damage the running app's screen, so it shows the text.
      if (this.#tell({ type: "status", text: built })) this.#options.log?.(`sytui dev: ${built}`);
      else this.#log(`sytui dev: ${built}\nsytui dev: waiting for changes`);
      return;
    }
    const restarting = this.#child !== null;
    await this.#kill();
    if (this.#stopping) return;
    if (restarting) this.#log("sytui dev: change detected, restarting");
    this.#sources.clear();
    if (built.inputs !== null) {
      for (const input of built.inputs) this.#sources.add(input);
      await this.#rebase([...built.inputs, ...this.#watch], since);
    } else if (this.#refresh) {
      this.#sources.add(this.#entry);
      await this.#rebase([this.#entry, ...this.#watch], since);
    }
    if (!this.#stopping) this.#spawn(built.file);
  }

  #spawn(file: string): void {
    const sink = this.#options.onOutput;
    const spawned = spawn(
      process.execPath,
      [...this.#nodeArguments(), file, ...this.#options.appArguments],
      {
        cwd: this.#cwd,
        env: this.#env,
        stdio:
          sink === undefined
            ? ["inherit", "inherit", "inherit", "ipc"]
            : ["inherit", "pipe", "pipe", "ipc"],
      },
    );
    this.#child = spawned;
    if (sink !== undefined) {
      spawned.stdout?.setEncoding("utf8").on("data", (chunk: string) => sink("stdout", chunk));
      spawned.stderr?.setEncoding("utf8").on("data", (chunk: string) => sink("stderr", chunk));
    }
    this.#options.onStart?.(spawned);
    spawned.on("message", (message: DevChildMessage) => this.#onMessage(spawned, message));
    spawned.once("exit", (code, signal) => this.#onExit(spawned, code, signal));
  }

  #onMessage(spawned: ChildProcess, message: DevChildMessage): void {
    if (this.#child !== spawned || this.#stopping) return;
    if (message.type === "restart") {
      this.#log(`sytui dev: ${relative(this.#cwd, message.reason)}`);
      this.#queue = this.#queue.then(() => this.#restart());
    } else if (message.type === "failed") {
      // The app shows it; the terminal is its screen.
      this.#options.log?.(`sytui dev: ${message.text}`);
    } else if (!this.#sources.has(message.path)) {
      this.#sources.add(message.path);
      const since = wallClock();
      // The roots are read when its turn comes: an earlier message may still be adding one.
      this.#queue = this.#queue.then(() => this.#rebase([...this.#roots, message.path], since));
    }
  }

  #onExit(spawned: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.#child !== spawned || this.#stopping) return;
    // A clean exit, or a signal someone sends to stop it, ends the session. A crash, native ones
    // included, keeps the watcher alive so the next edit restarts the app.
    if (code === 0 || STOP_SIGNALS.some((stop) => stop === signal)) {
      this.#shutdown(0);
      return;
    }
    this.#child = null;
    if (this.#refresh) {
      // A missing import is fixed by a file the app never loaded.
      this.#queue = this.#queue.then(() =>
        this.#rebase([dirname(this.#entry), ...this.#watch, ...this.#sources], wallClock()),
      );
    }
    const how = signal === null ? `exited with code ${String(code)}` : `was killed by ${signal}`;
    this.#log(`sytui dev: app ${how}; waiting for changes`);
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
