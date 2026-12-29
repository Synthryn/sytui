// Preloaded by `sytui dev` into the app process (`--import`). It ends the app when the dev command
// dies, and with `?refresh=<entry>` on its URL it keeps component state across saves: app modules
// get the Fast Refresh transform, and a changed one is evaluated again under a new `?v=` URL.

import { existsSync, readFileSync, statSync } from "node:fs";
import * as nodeModule from "node:module";
import { dirname, extname, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setDevStatus } from "./runtime/dev-status.ts";
import { fireAndReport } from "./runtime/promise-observation.ts";
import { isRecord } from "./runtime/guards.ts";

/** What the child tells the dev command. */
export type DevChildMessage =
  | { readonly type: "module"; readonly path: string }
  | { readonly type: "restart"; readonly reason: string }
  | { readonly type: "failed"; readonly text: string };

/** What the dev command tells the child. */
export type DevParentMessage =
  | { readonly type: "update"; readonly paths: readonly string[] }
  | { readonly type: "status"; readonly text: string | null };

interface RefreshRuntime {
  readonly injectIntoGlobalHook: (global: object) => void;
  readonly register: (type: unknown, id: string) => void;
  readonly createSignatureFunctionForTransform: () => unknown;
  readonly isLikelyComponentType: (value: unknown) => boolean;
  readonly performReactRefresh: () => unknown;
}

interface TransformError {
  readonly message: string;
  readonly codeframe: string | null;
  readonly labels: readonly { readonly start: number }[];
}

interface Transform {
  readonly transformSync: (
    path: string,
    source: string,
    options: Record<string, unknown>,
  ) => {
    readonly code: string;
    readonly map?: { readonly mappings: string };
    readonly errors: readonly TransformError[];
  };
}

const isRefreshRuntime = (value: unknown): value is RefreshRuntime =>
  isRecord(value) && typeof value["performReactRefresh"] === "function";

const isTransform = (value: unknown): value is Transform =>
  isRecord(value) && typeof value["transformSync"] === "function";

const APP_EXTENSIONS = [".tsx", ".ts", ".jsx", ".mts", ".cts"];
const RESOLVE_SUFFIXES = [".ts", ".tsx", ".jsx", ".js", "/index.ts", "/index.tsx", "/index.js"];
const FRAMEWORK_DIRECTORY = dirname(fileURLToPath(import.meta.url)) + sep;
// shortcut: each refresh keeps the old module versions alive, so the app restarts after this many.
const REFRESH_LIMIT = 200;

const send = (message: DevChildMessage): void => void process.send?.(message);

const isAppModule = (path: string): boolean =>
  APP_EXTENSIONS.includes(extname(path)) &&
  !path.includes(`${sep}node_modules${sep}`) &&
  !path.startsWith(FRAMEWORK_DIRECTORY);

const pathOf = (url: string): string => fileURLToPath(url.split("?")[0] ?? url);

/** `file:line:column` of the first syntax error, with the code frame the transform drew. */
function transformFailure(path: string, source: string, error: TransformError): Error {
  const before = source.slice(0, error.labels[0]?.start ?? 0).split("\n");
  const at = `${path}:${String(before.length)}:${String((before.at(-1)?.length ?? 0) + 1)}`;
  return new SyntaxError(`${at}: ${error.message}\n${error.codeframe ?? ""}`);
}

const hasFunctions = (value: unknown, names: readonly string[]): boolean =>
  isRecord(value) && names.every((name) => typeof value[name] === "function");

const isRefreshRuntime = (value: unknown): value is RefreshRuntime =>
  hasFunctions(value, [
    "injectIntoGlobalHook",
    "register",
    "createSignatureFunctionForTransform",
    "isLikelyComponentType",
    "performReactRefresh",
  ]);

const isTransform = (value: unknown): value is Transform => hasFunctions(value, ["transformSync"]);

/** Install the module hooks; returns what applies a set of changed files. */
function startRefresh(entry: string): (paths: readonly string[]) => Promise<void> {
  const fromApp = nodeModule.createRequire(entry);
  const runtime: unknown = fromApp("react-refresh/runtime");
  const transformer: unknown = fromApp("oxc-transform");
  if (!isRefreshRuntime(runtime) || !isTransform(transformer)) {
    throw new Error("react-refresh or oxc-transform has an unexpected shape");
  }
  const { transformSync } = transformer;
  runtime.injectIntoGlobalHook(globalThis);
  Reflect.set(globalThis, Symbol.for("sytui.dev.refresh"), runtime);

  const versions = new Map<string, number>();
  const importers = new Map<string, Set<string>>();
  const loaded = new Set<string>();
  const transform = (path: string) => {
    const source = readFileSync(path, "utf8");
    const result = transformSync(path, source, {
      jsx: {
        runtime: "automatic",
        importSource: "@synthryn/sytui",
        development: true,
        refresh: {},
      },
      sourcemap: true,
    });
    const failure = result.errors[0];
    if (failure !== undefined) throw transformFailure(path, source, failure);
    return result;
  };
  const urlFor = (path: string): string => {
    const version = versions.get(path);
    const url = pathToFileURL(path).href;
    return version === undefined ? url : `${url}?v=${String(version)}`;
  };

  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      const parent =
        context.parentURL?.startsWith("file:") === true ? pathOf(context.parentURL) : undefined;
      let target = specifier;
      // TypeScript's own conventions, which the bundler allows and Node does not.
      if (parent !== undefined && isAppModule(parent) && specifier.startsWith(".")) {
        const path = resolvePath(dirname(parent), specifier);
        const isFile = statSync(path, { throwIfNoEntry: false })?.isFile() === true;
        if (!isFile) {
          const stem = path.replace(/\.[mc]?jsx?$/u, "");
          const found = RESOLVE_SUFFIXES.map((suffix) => stem + suffix).find((file) =>
            existsSync(file),
          );
          if (found !== undefined) target = pathToFileURL(found).href;
        }
      }
      const result = nextResolve(target, context);
      if (!result.url.startsWith("file:")) return result;
      const path = pathOf(result.url);
      if (!isAppModule(path)) return result;
      if (parent !== undefined && isAppModule(parent)) {
        const known = importers.get(path) ?? new Set();
        importers.set(path, known.add(parent));
      }
      return { url: urlFor(path), format: "module", shortCircuit: true };
    },
    load(url, context, nextLoad) {
      if (!url.startsWith("file:")) return nextLoad(url, context);
      const path = pathOf(url);
      if (!isAppModule(path)) return nextLoad(url, context);
      // Before the transform, so a file with a syntax error is watched too.
      loaded.add(path);
      send({ type: "module", path });
      const result = transform(path);
      // One line, so the source map is off by exactly the one line it is told about.
      const prelude =
        `const $RefreshReg$ = (type, name) => globalThis[Symbol.for("sytui.dev.refresh")].register(type, ${JSON.stringify(`${path} `)} + name); ` +
        `const $RefreshSig$ = () => globalThis[Symbol.for("sytui.dev.refresh")].createSignatureFunctionForTransform();\n`;
      const map: unknown = result.map;
      const inline =
        !isRecord(map) || typeof map.mappings !== "string"
          ? ""
          : `\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(
              JSON.stringify({ ...map, mappings: `;${map.mappings}` }),
            ).toString("base64")}`;
      return { format: "module", source: prelude + result.code + inline, shortCircuit: true };
    },
  });

  let refreshes = 0;
  // Files of an update that failed: the next one applies them along with its own.
  const unapplied = new Set<string>();
  return async (paths) => {
    const queue = [...new Set([...unapplied, ...paths])];
    const seen = new Set(queue);
    try {
      // A broken file keeps the running app, also where the edit needs a restart.
      for (const path of queue) if (loaded.has(path) && existsSync(path)) transform(path);
      // The array grows while it is walked: an importer of a non-component module is added.
      for (const path of queue) {
        if (path === entry || !loaded.has(path)) {
          send({ type: "restart", reason: `${path} cannot be refreshed in place` });
          return;
        }
        versions.set(path, (versions.get(path) ?? 0) + 1);
        // Runtime-selected: the changed app module under its new version.
        const namespace: unknown = await import(urlFor(path));
        const values = isRecord(namespace) ? Object.values(namespace) : [];
        // A module that exports only components is where an update stops.
        if (values.length > 0 && values.every((value) => runtime.isLikelyComponentType(value)))
          continue;
        for (const parent of importers.get(path) ?? []) {
          if (!seen.has(parent)) {
            seen.add(parent);
            queue.push(parent);
          }
        }
      }
    } catch (error: unknown) {
      for (const path of seen) unapplied.add(path);
      const text = `update failed, the old version is running\n${String(error)}`;
      setDevStatus(text);
      send({ type: "failed", text });
      return;
    }
    unapplied.clear();
    setDevStatus(null);
    runtime.performReactRefresh();
    refreshes += 1;
    if (refreshes >= REFRESH_LIMIT) send({ type: "restart", reason: "refresh limit reached" });
  };
}

function connect(): void {
  const refreshEntry = new URL(import.meta.url).searchParams.get("refresh");
  const apply = refreshEntry === null ? undefined : startRefresh(refreshEntry);
  let queue = Promise.resolve();
  process.on("message", (message: DevParentMessage) => {
    if (message.type === "status") setDevStatus(message.text);
    else if (apply !== undefined) {
      queue = queue.then(() => apply(message.paths));
      fireAndReport(queue, (cause) => setDevStatus(`refresh failed: ${String(cause)}`));
    }
  });
  // The dev command was killed: SIGTERM lets the app restore the terminal before it exits.
  process.once("disconnect", () => process.kill(process.pid, "SIGTERM"));
  // Listening must not keep an app alive that has nothing else to do.
  process.channel?.unref();
}

if (process.send !== undefined) connect();
