import assert from "node:assert/strict";
import { win32 } from "node:path";
import test from "node:test";
import { resolveNpmInvocation } from "./packaged-closure.mjs";

const execPath = "C:\\Program Files\\nodejs\\node.exe";
const npmCli = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
const regularFile = Object.freeze({ isFile: () => true, isSymbolicLink: () => false });

function windowsFixture({ symlinkPath, reparsePath, reparseTarget, available = npmCli } = {}) {
  const files = new Map();
  let current = available;
  while (true) {
    const entry = current;
    files.set(current, {
      isDirectory: () => entry !== available,
      isFile: () => entry === available,
      isSymbolicLink: () => entry === symlinkPath,
    });
    const parent = win32.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  files.set(execPath, {
    isDirectory: () => false,
    isFile: () => true,
    isSymbolicLink: () => false,
  });
  return {
    lstat(path) {
      const metadata = files.get(path);
      if (metadata === undefined) throw new Error("ENOENT");
      return metadata;
    },
    realpath(path) {
      if (path === reparsePath) return reparseTarget;
      if (!files.has(path)) throw new Error("ENOENT");
      return path;
    },
  };
}

function windowsInvocation(options = {}) {
  const fixture = windowsFixture(options.fixture);
  return resolveNpmInvocation({
    platform: "win32",
    execPath,
    lstat: (path) => fixture.lstat(path),
    realpath: (path) => fixture.realpath(path),
    ...options,
  });
}

void test("resolves a trusted Windows npm CLI with path spaces on non-Windows hosts", () => {
  const seen = [];
  const invocation = windowsInvocation({
    environment: { npm_execpath: "npm-cli.js" },
    lstat: (path) => {
      seen.push(path);
      return windowsFixture().lstat(path);
    },
  });

  assert.deepEqual(invocation, { command: execPath, args: [npmCli] });
  assert.equal(seen.at(-1), npmCli);
  assert.equal(seen.includes("npm-cli.js"), false);
});

void test("canonicalizes a symlinked Windows Node installation before locating npm", () => {
  const linkedExecPath = "C:\\nvm4w\\nodejs\\node.exe";
  const canonicalExecPath = "C:\\Users\\schup\\AppData\\Local\\nvm\\v22.23.2\\node.exe";
  const canonicalNpmCli =
    "C:\\Users\\schup\\AppData\\Local\\nvm\\v22.23.2\\node_modules\\npm\\bin\\npm-cli.js";
  const invocation = windowsInvocation({
    execPath: linkedExecPath,
    fixture: {
      available: canonicalNpmCli,
      reparsePath: linkedExecPath,
      reparseTarget: canonicalExecPath,
    },
  });

  assert.deepEqual(invocation, { command: canonicalExecPath, args: [canonicalNpmCli] });
});
void test("keeps the npm command fallback for direct non-Windows invocation", () => {
  for (const platform of ["darwin", "linux"]) {
    assert.deepEqual(resolveNpmInvocation({ platform }), { command: "npm", args: [] });
  }
});

void test("rejects a relative process executable before resolving a CLI", () => {
  let lstatCalls = 0;
  assert.throws(
    () =>
      resolveNpmInvocation({
        platform: "win32",
        execPath: "node.exe",
        lstat: () => {
          lstatCalls += 1;
          return regularFile;
        },
      }),
    /packaged closure npm CLI is unavailable/u,
  );
  assert.equal(lstatCalls, 0);
});

void test("fails closed for missing, arbitrary, and symlinked npm CLIs", () => {
  const cases = [
    { name: "missing", fixture: { available: "C:\\other\\npm-cli.js" } },
    { name: "symlink", fixture: { symlinkPath: npmCli } },
    {
      name: "arbitrary canonical path",
      fixture: { reparsePath: npmCli, reparseTarget: "C:\\Temp\\untrusted.js" },
    },
    {
      name: "reparse-point parent",
      fixture: {
        reparsePath: "C:\\Program Files\\nodejs\\node_modules\\npm",
        reparseTarget: "D:\\untrusted\\npm",
      },
    },
    {
      name: "relative canonical path",
      fixture: { reparsePath: npmCli, reparseTarget: "npm-cli.js" },
    },
  ];

  for (const { name, fixture } of cases) {
    assert.throws(
      () => windowsInvocation({ fixture }),
      /packaged closure npm CLI is unavailable/u,
      name,
    );
  }
});
