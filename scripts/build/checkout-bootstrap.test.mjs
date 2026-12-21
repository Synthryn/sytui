import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { supportsCanonicalNodeVersion } from "../release/release-package-contract.mjs";
import {
  parseArguments,
  resolveCheckoutNpmInvocation,
  runCheckoutBootstrap,
} from "./checkout-bootstrap.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sytui-checkout-bootstrap-test-"));
  writeFileSync(join(root, "package.json"), '{"name":"fixture","version":"0.0.0"}\n');
  mkdirSync(join(root, "node_modules"));
  mkdirSync(join(root, "packages"));
  const packageRoot = join(root, "packages", "sytui");
  mkdirSync(packageRoot);
  writeFileSync(join(packageRoot, "package.json"), '{"name":"fixture","version":"0.0.0"}\n');
  return root;
}

void test("matches the canonical Node engine boundary", () => {
  assert.equal(supportsCanonicalNodeVersion("22.22.1"), true);
  for (const version of ["22.23.2", "24.15.0", "26.0.0"]) {
    assert.equal(supportsCanonicalNodeVersion(version), true, version);
  }
  for (const version of ["22.0.0", "22.22.0", "23.0.0", "24.14.1", "25.0.0", "27.0.0"]) {
    assert.equal(supportsCanonicalNodeVersion(version), false, version);
  }
});

void test("runs the complete offline checkout bootstrap without a shell", () => {
  const root = fixture();
  const calls = [];
  let packDirectory;
  try {
    const appRoot = join(root, "hello-sytui");
    const result = runCheckoutBootstrap({
      root,
      appDirectory: appRoot,
      node: "node",
      nodeVersion: "22.22.1",
      npm: { command: "npm", args: [] },
      execute(command, args, options) {
        calls.push({ command, args, cwd: options.cwd });
        const destinationIndex = args.indexOf("--pack-destination");
        if (destinationIndex >= 0) {
          packDirectory = args[destinationIndex + 1];
          assert.equal(basename(options.cwd), "sytui");
          writeFileSync(join(packDirectory, "sytui-0.0.0.tgz"), "fixture archive");
        }
      },
    });

    assert.equal(result, appRoot);
    assert.equal(calls[0]?.args.join(" "), "run build");
    assert.equal(calls[1]?.args.at(-1), "pack:check");
    assert.equal(calls[2]?.args.at(-2), "starter");
    const install = calls.find((call) => call.args.includes("install"));
    assert.ok(install);
    assert.deepEqual(install.args, [
      "--prefix",
      appRoot,
      "install",
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--package-lock=false",
      "--no-save",
      join(packDirectory, "sytui-0.0.0.tgz"),
    ]);
    assert.equal(calls.at(-1)?.args.join(" "), `--prefix ${appRoot} run check`);
    assert.equal(existsSync(packDirectory), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects unsupported Node versions before touching the checkout", () => {
  for (const nodeVersion of ["22.0.0", "22.22.0", "23.0.0", "24.14.1", "27.0.0"]) {
    assert.throws(
      () => runCheckoutBootstrap({ nodeVersion, execute: () => assert.fail() }),
      /checkout bootstrap requires Node\.js >=22.22.1 <23/u,
    );
  }
});

void test("resolves the bundled npm CLI directly on Windows", () => {
  const execPath = "C:\\Program Files\\nodejs\\node.exe";
  const npmCli = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
  const invocation = resolveCheckoutNpmInvocation({
    platform: "win32",
    execPath,
    lstat(path) {
      if (path === npmCli) {
        return { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false };
      }
      if (path.startsWith("C:\\Program Files") || path === "C:\\") {
        return { isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false };
      }
      throw new Error("ENOENT");
    },
    realpath(path) {
      return path;
    },
  });
  assert.deepEqual(invocation, { command: execPath, args: [npmCli] });
});

void test("parses one destination and rejects extra options", () => {
  assert.deepEqual(parseArguments(["--", "./app"]), { appDirectory: "./app" });
  assert.deepEqual(parseArguments(["--help"]), { help: true });
  assert.throws(() => parseArguments(["./one", "./two"]), /only one app directory/u);
  assert.throws(() => parseArguments(["--offline"]), /use --help for usage/u);
});

void test("documents the bootstrap command instead of the manual archive loop", () => {
  const document = readFileSync(join(import.meta.dirname, "../../docs/getting-started.md"), "utf8");
  assert.match(document, /pnpm run bootstrap \.\/hello-sytui/u);
  assert.match(document, /pnpm run bootstrap \.\/my-terminal-app/u);
  assert.doesNotMatch(document, /for package in/u);
  assert.doesNotMatch(document, /npm --prefix "\$APP_ROOT" install --offline/u);
});
