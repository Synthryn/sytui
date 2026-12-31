import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SytuiAppError } from "../errors.ts";
import type { SytuiConfig } from "./types.ts";
import { isPromise, validateConfig } from "./validate.ts";

/** Config file names in priority order; the first that exists wins. */
const CONFIG_FILE_NAMES = [
  "sytui.config.ts",
  "sytui.config.mts",
  "sytui.config.js",
  "sytui.config.mjs",
] as const;

/** Names that look like a config and are not read. */
const UNREAD_CONFIG_NAMES = ["sytui.config.json", "sytui.config.cjs", "sytui.config.cts"] as const;

/** The runtime cannot run TypeScript at all, as opposed to a file it cannot strip. */
const TYPESCRIPT_RUNTIME_CODES = new Set([
  "ERR_UNKNOWN_FILE_EXTENSION",
  "ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING",
]);

/** A path that does not exist (or has a non-directory parent) is an expected entry state; other I/O errors are not. */
function isMissingPath(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

/** The working directory is only asked for a relative entry: a deleted folder has none. */
function absolute(entry: string, cwd: string | undefined): string {
  return cwd === undefined ? resolve(entry) : resolve(cwd, entry);
}

/** The nearest directory holding a `package.json`, walking up from `entry`; `null` when there is none. */
export function findProjectRoot(entry: string | undefined, cwd?: string): string | null {
  if (entry !== undefined) {
    let directory: string;
    try {
      directory = dirname(realpathSync(absolute(entry, cwd)));
    } catch (error: unknown) {
      if (!isMissingPath(error)) throw error;
      directory = dirname(absolute(entry, cwd));
    }
    for (;;) {
      if (existsSync(join(directory, "package.json"))) return directory;
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  // Never the working directory: a config is code, and the folder an app starts in may be hostile.
  return null;
}

export function discoverConfigFile(
  options: { readonly entry?: string | undefined; readonly cwd?: string } = {},
): string | null {
  const root = findProjectRoot(options.entry, options.cwd);
  if (root === null) return null;
  for (const name of CONFIG_FILE_NAMES) {
    const candidate = join(root, name);
    if (existsSync(candidate)) return candidate;
  }
  const unread = UNREAD_CONFIG_NAMES.find((name) => existsSync(join(root, name)));
  if (unread !== undefined) {
    process.emitWarning(
      `${join(root, unread)} is not read; name the config one of ${CONFIG_FILE_NAMES.join(", ")}`,
    );
  }
  return null;
}

export async function loadConfigFile(file: string): Promise<SytuiConfig> {
  let imported: unknown;
  try {
    imported = await import(pathToFileURL(file).href);
  } catch (cause: unknown) {
    const code: unknown =
      typeof cause === "object" && cause !== null ? Reflect.get(cause, "code") : undefined;
    if (code === "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX") {
      throw new SytuiAppError({
        code: "SYTUI_CONFIG_TYPESCRIPT_UNSUPPORTED",
        message: `${file} could not be loaded: it uses TypeScript that Node cannot strip (enum, namespace, parameter properties)${cause instanceof Error ? `: ${cause.message}` : ""}`,
        remedy: "use erasable TypeScript syntax only in the config file, or run under tsx or bun",
        cause,
      });
    }
    if (typeof code === "string" && TYPESCRIPT_RUNTIME_CODES.has(code)) {
      throw new SytuiAppError({
        code: "SYTUI_CONFIG_TYPESCRIPT_UNSUPPORTED",
        message: `${file} could not be loaded: this runtime cannot run TypeScript config files`,
        remedy:
          "run under Node 22.18+ or 24 (type stripping; erasable syntax only), tsx or bun, or rename the file to sytui.config.mjs",
        cause,
      });
    }
    throw new SytuiAppError({
      code: "SYTUI_CONFIG_LOAD_FAILED",
      message: `${file} could not be loaded${cause instanceof Error ? `: ${cause.message}` : ""}`,
      remedy: "fix the error in the config file or remove it",
      cause,
    });
  }
  const exported: unknown =
    typeof imported === "object" && imported !== null
      ? Reflect.get(imported, "default")
      : undefined;
  if (exported === undefined) {
    throw new SytuiAppError({
      code: "SYTUI_CONFIG_INVALID",
      message: `${file}: expected a default export (export default defineConfig({ ... }))`,
      remedy: "default-export the object returned by defineConfig()",
    });
  }
  if (isPromise(exported)) {
    throw new SytuiAppError({
      code: "SYTUI_CONFIG_INVALID",
      message: `${file}: the default export is a promise; await it first`,
      remedy: "export default await ...",
    });
  }
  try {
    return validateConfig(exported);
  } catch (cause: unknown) {
    if (cause instanceof SytuiAppError) {
      throw new SytuiAppError({
        code: cause.code,
        message: `${file}: ${cause.message}`,
        remedy: cause.remedy,
      });
    }
    throw cause;
  }
}
