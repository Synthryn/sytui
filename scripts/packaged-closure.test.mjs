import assert from "node:assert/strict";
import test from "node:test";
import { resolveNpmInvocation } from "./packaged-closure.mjs";

void test("uses Node and npm's JavaScript CLI on Windows without splitting paths", () => {
  const execPath = "C:\\Program Files\\nodejs\\node.exe";
  const npmCli = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
  const invocation = resolveNpmInvocation({
    platform: "win32",
    execPath,
    environment: { npm_execpath: npmCli },
    exists: (path) => path === npmCli,
  });

  assert.deepEqual(invocation, { command: execPath, args: [npmCli] });
});

void test("resolves the bundled npm JavaScript CLI when Windows omits npm_execpath", () => {
  const execPath = "C:\\Program Files\\nodejs\\node.exe";
  const npmCli = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
  const invocation = resolveNpmInvocation({
    platform: "win32",
    execPath,
    environment: {},
    exists: (path) => path === npmCli,
  });

  assert.deepEqual(invocation, { command: execPath, args: [npmCli] });
});

void test("keeps the npm command fallback for direct non-Windows invocation", () => {
  assert.deepEqual(
    resolveNpmInvocation({ platform: "linux", environment: {}, exists: () => false }),
    { command: "npm", args: [] },
  );
});

void test("fails closed when Windows has no usable npm JavaScript CLI", () => {
  assert.throws(
    () =>
      resolveNpmInvocation({
        platform: "win32",
        execPath: "C:\\Program Files\\nodejs\\node.exe",
        environment: {},
        exists: () => false,
      }),
    /packaged closure npm CLI is unavailable/u,
  );
  assert.throws(
    () =>
      resolveNpmInvocation({
        platform: "win32",
        environment: { npm_execpath: "C:\\Program Files\\nodejs\\npm.cmd" },
        exists: () => true,
      }),
    /packaged closure npm CLI is unavailable/u,
  );
});
