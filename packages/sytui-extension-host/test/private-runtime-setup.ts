import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PRIVATE_RUNTIME_ROOT_KEY = "__sytuiExtensionHostTestPrivateRuntimeRoot";
const testGlobal = globalThis as typeof globalThis & {
  [PRIVATE_RUNTIME_ROOT_KEY]?: string;
};

const runtimeRoot =
  testGlobal[PRIVATE_RUNTIME_ROOT_KEY] ??
  mkdtempSync(join(tmpdir(), `sytui-extension-host-test-${String(process.pid)}-`));

if (testGlobal[PRIVATE_RUNTIME_ROOT_KEY] === undefined) {
  Object.defineProperty(testGlobal, PRIVATE_RUNTIME_ROOT_KEY, {
    configurable: false,
    enumerable: false,
    value: runtimeRoot,
    writable: false,
  });
  process.once("exit", () => {
    rmSync(runtimeRoot, { recursive: true, force: true });
  });
}

process.env.NODE_ENV = "test";
process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT = runtimeRoot;
