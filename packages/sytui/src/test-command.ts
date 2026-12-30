// `sytui test`: bundles TypeScript test files as `sytui dev` does and runs them with `node --test`.

import { spawn } from "node:child_process";
import { rmdirSync, rmSync } from "node:fs";
import { dirname, extname, join, resolve as resolvePath } from "node:path";
import { snapshotTree } from "./dev-scan.ts";
import { buildEntry, OUT_DIRECTORY } from "./dev.ts";

const TEST_USAGE = "usage: sytui test [<file>...] [-- <node --test options>]";
const TEST_FILE = /\.test\.[mc]?[jt]sx?$/u;
const BUNDLED = new Set([".ts", ".tsx", ".jsx", ".mts", ".cts"]);

export interface SytuiTestArguments {
  /** Test files; every `*.test.*` file under the working directory when empty. */
  readonly files: readonly string[];
  /** Flags for `node --test`. */
  readonly nodeArguments: readonly string[];
}

export interface SytuiTestOptions extends SytuiTestArguments {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  /** Receives the runner's output instead of inheriting the terminal (tests). */
  readonly onOutput?: (chunk: string) => void;
}

/** `[<file>...] [-- <node --test flags>]`. */
export function parseTestArguments(arguments_: readonly string[]): SytuiTestArguments {
  const separator = arguments_.indexOf("--");
  const files = separator < 0 ? arguments_ : arguments_.slice(0, separator);
  const option = files.find((file) => file.startsWith("-"));
  if (option !== undefined) throw new Error(`unknown test option: ${option}\n${TEST_USAGE}`);
  return { files, nodeArguments: separator < 0 ? [] : arguments_.slice(separator + 1) };
}

/** Removes a directory that nothing else is using. */
function removeIfEmpty(directory: string): void {
  try {
    rmdirSync(directory);
  } catch (error: unknown) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "ENOTEMPTY" && code !== "ENOENT") throw error;
  }
}

/** Resolves with the runner's exit code; rejects when a file cannot be found or built. */
export async function runTests(options: SytuiTestOptions): Promise<number> {
  const cwd = options.cwd ?? process.cwd();
  const sources =
    options.files.length > 0
      ? options.files.map((file) => resolvePath(cwd, file))
      : [...(await snapshotTree([cwd])).keys()].filter((path) => TEST_FILE.test(path)).toSorted();
  if (sources.length === 0) throw new Error(`no *.test.* files under ${cwd}`);
  const outDirectories: string[] = [];
  try {
    const files: string[] = [];
    for (const [index, source] of sources.entries()) {
      if (!BUNDLED.has(extname(source))) {
        files.push(source);
        continue;
      }
      const outDirectory = join(
        dirname(source),
        OUT_DIRECTORY,
        `test-${String(process.pid)}-${String(index)}`,
      );
      outDirectories.push(outDirectory);
      // A test opens its fixtures and golden files beside its own source.
      const built = await buildEntry(source, outDirectory, { sourceMeta: true });
      if (typeof built === "string") throw new Error(`${source}: ${built}`);
      files.push(built.file);
    }
    return await runNode([...options.nodeArguments, ...files], cwd, options);
  } finally {
    for (const directory of outDirectories) {
      rmSync(directory, { recursive: true, force: true });
      removeIfEmpty(dirname(directory));
    }
  }
}

async function runNode(
  arguments_: readonly string[],
  cwd: string,
  options: SytuiTestOptions,
): Promise<number> {
  const sink = options.onOutput;
  const child = spawn(process.execPath, ["--enable-source-maps", "--test", ...arguments_], {
    cwd,
    ...(options.env === undefined ? {} : { env: options.env }),
    stdio: sink === undefined ? "inherit" : ["ignore", "pipe", "pipe"],
  });
  if (sink !== undefined) {
    child.stdout?.setEncoding("utf8").on("data", sink);
    child.stderr?.setEncoding("utf8").on("data", sink);
  }
  // Ctrl+C reaches the runner too; this process stays to remove what it built.
  const forward = (signal: NodeJS.Signals): void => void child.kill(signal);
  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  const exit = Promise.withResolvers<number>();
  child.once("error", exit.reject);
  child.once("close", (code) => exit.resolve(code ?? 1));
  try {
    return await exit.promise;
  } finally {
    process.off("SIGINT", forward);
    process.off("SIGTERM", forward);
  }
}
