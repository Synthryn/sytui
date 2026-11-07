import fs, { constants } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll } from "vitest";

const PRIVATE_RUNTIME_ROOT_KEY = "__sytuiExtensionHostTestPrivateRuntimeRoot";
const SETUP_ROOT_FLAGS =
  constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const cleanupScript = fileURLToPath(new URL("./private-runtime-test-cleanup.py", import.meta.url));

interface OwnedTestRoot {
  readonly path: string;
  readonly name: string;
  readonly device: number;
  readonly inode: number;
  readonly parentDescriptor: number;
  readonly rootDescriptor: number;
  removed: boolean;
}

const testGlobal = globalThis as typeof globalThis & {
  [PRIVATE_RUNTIME_ROOT_KEY]?: OwnedTestRoot;
};

const priorRoot = testGlobal[PRIVATE_RUNTIME_ROOT_KEY];
const runtimeRoot =
  priorRoot === undefined || priorRoot.removed ? createOwnedTestRoot() : priorRoot;
const registerCleanup = runtimeRoot !== priorRoot;

if (registerCleanup) {
  Object.defineProperty(testGlobal, PRIVATE_RUNTIME_ROOT_KEY, {
    configurable: true,
    enumerable: false,
    value: runtimeRoot,
    writable: true,
  });
}

const priorEnvironment = { TMPDIR: process.env.TMPDIR, HOME: process.env.HOME };
const testRuntimePath = join(
  runtimeRoot.path,
  `sytui-private-runtime-${String(process.getuid?.())}`,
);
fs.mkdirSync(testRuntimePath, { mode: 0o700, recursive: true });
fs.mkdirSync(join(runtimeRoot.path, ".sytui"), { mode: 0o700, recursive: true });
process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT = testRuntimePath;
process.env.TMPDIR = runtimeRoot.path;
process.env.HOME = runtimeRoot.path;

const { cleanupPrivateRuntime } = await import("../src/private-runtime.ts");

if (registerCleanup) {
  const teardown = (): void => {
    if (runtimeRoot.removed) return;
    cleanupPrivateRuntime();
    const result = spawnSync(
      "python3",
      [cleanupScript, runtimeRoot.name, String(runtimeRoot.device), String(runtimeRoot.inode)],
      {
        encoding: "utf8",
        stdio: [
          "ignore",
          "ignore",
          "pipe",
          runtimeRoot.parentDescriptor,
          runtimeRoot.rootDescriptor,
        ],
      },
    );
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0)
      throw new Error(
        `private runtime test root cleanup failed: ${result.stderr.trim() || String(result.status)}`,
      );
    runtimeRoot.removed = true;
    fs.closeSync(runtimeRoot.rootDescriptor);
    fs.closeSync(runtimeRoot.parentDescriptor);
    if (process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT === testRuntimePath)
      process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT = "";
    if (process.env.TMPDIR === runtimeRoot.path) {
      if (priorEnvironment.TMPDIR === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = priorEnvironment.TMPDIR;
    }
    if (process.env.HOME === runtimeRoot.path) {
      if (priorEnvironment.HOME === undefined) delete process.env.HOME;
      else process.env.HOME = priorEnvironment.HOME;
    }
    const leaked = fs.readdirSync(packageRoot).filter((name) => name.startsWith("tsx-"));
    if (leaked.length > 0)
      throw new Error(`tsx caches must stay outside the checkout: ${leaked.join(", ")}`);
  };
  afterAll(teardown);
  process.once("exit", teardown);
}

function createOwnedTestRoot(): OwnedTestRoot {
  if (typeof constants.O_DIRECTORY !== "number" || typeof constants.O_NOFOLLOW !== "number")
    throw new Error("private runtime test root cleanup requires directory-safe descriptors");

  const parent = fs.realpathSync(tmpdir());
  const path = fs.mkdtempSync(join(parent, `sytui-extension-host-test-${String(process.pid)}-`));
  const name = basename(path);
  let parentDescriptor: number | null = null;
  let rootDescriptor: number | null = null;
  try {
    parentDescriptor = fs.openSync(dirname(path), SETUP_ROOT_FLAGS);
    rootDescriptor = fs.openSync(path, SETUP_ROOT_FLAGS);
    const root = fs.fstatSync(rootDescriptor);
    const entry = fs.lstatSync(path);
    if (
      !root.isDirectory() ||
      entry.isSymbolicLink() ||
      root.dev !== entry.dev ||
      root.ino !== entry.ino
    )
      throw new Error("private runtime test root identity changed during setup");
    return {
      path,
      name,
      device: root.dev,
      inode: root.ino,
      parentDescriptor,
      rootDescriptor,
      removed: false,
    };
  } catch (cause: unknown) {
    if (rootDescriptor !== null) fs.closeSync(rootDescriptor);
    if (parentDescriptor !== null) fs.closeSync(parentDescriptor);
    throw cause;
  }
}
