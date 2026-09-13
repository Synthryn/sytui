#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveNpmInvocation } from "./packaged-closure.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const LOCAL_PACKAGE_DIRECTORIES = Object.freeze([
  "sytui-spec",
  "sytui-core",
  "sytui-controllers",
  "sytui-extension-sdk",
  "sytui-extension-host",
  "sytui-host-node",
  "sytui-jsx",
  "sytui-ui",
  "sytui-testing",
  "sytui",
]);
const SUPPORTED_NODE_RANGE = ">=22 <25";
const DEFAULT_APP_DIRECTORY = "hello-sytui";
const HELP = `Usage: npm run bootstrap -- [directory]

Build and install the private SyTUI package closure into a fresh local app.
The default directory is ./hello-sytui. The package install is always offline.
`;

function supportedNodeVersion(version) {
  const major = Number.parseInt(String(version).split(".", 1)[0] ?? "", 10);
  return Number.isInteger(major) && major >= 22 && major < 25;
}

function assertSupportedNode(version) {
  if (supportedNodeVersion(version)) return;
  throw new Error(
    `checkout bootstrap requires Node.js ${SUPPORTED_NODE_RANGE}; found ${String(version)}. ` +
      "Use Node.js 22, 23, or 24 and run the command again.",
  );
}

function requireDirectory(path, label) {
  if (existsSync(path) && statSync(path).isDirectory()) return;
  throw new Error(
    `checkout bootstrap prerequisite is missing: ${label} (${path}). Run npm ci first.`,
  );
}

function assertPrerequisites(root) {
  const rootManifest = join(root, "package.json");
  if (!existsSync(rootManifest)) {
    throw new Error(`checkout bootstrap repository manifest is missing: ${rootManifest}`);
  }
  requireDirectory(join(root, "node_modules"), "installed workspace dependencies");
  requireDirectory(join(root, "packages"), "packages directory");
  for (const directory of LOCAL_PACKAGE_DIRECTORIES) {
    requireDirectory(join(root, "packages", directory), `package ${directory}`);
    const manifest = join(root, "packages", directory, "package.json");
    if (!existsSync(manifest))
      throw new Error(`checkout bootstrap package manifest is missing: ${manifest}`);
  }
}

function runCommand(command, args, { cwd, environment = process.env, label }) {
  const result = spawnSync(command, args, {
    cwd,
    env: environment,
    encoding: "utf8",
    shell: false,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error !== undefined) {
    throw new Error(`checkout bootstrap ${label} could not start: ${result.error.message}`, {
      cause: result.error,
    });
  }
  if (result.status !== 0) {
    throw new Error(
      `checkout bootstrap ${label} failed with exit code ${String(result.status ?? 1)}. ` +
        "Check the preceding output and fix the reported prerequisite.",
    );
  }
}

function newArchives(directory, before) {
  const archives = readdirSync(directory)
    .filter((entry) => entry.endsWith(".tgz") && !before.has(entry))
    .map((entry) => join(directory, entry));
  if (archives.length !== 1) {
    throw new Error(
      `checkout bootstrap expected one archive per package, found ${String(archives.length)} in ${directory}`,
    );
  }
  return archives[0];
}

export function parseArguments(argumentsList = process.argv.slice(2)) {
  const args = argumentsList[0] === "--" ? argumentsList.slice(1) : argumentsList;
  if (args.includes("--help") || args.includes("-h")) {
    if (args.length !== 1)
      throw new Error("checkout bootstrap accepts only --help or one directory");
    return Object.freeze({ help: true });
  }
  if (args.some((argument) => argument.startsWith("-"))) {
    throw new Error("checkout bootstrap accepts one directory; use --help for usage");
  }
  if (args.length > 1) throw new Error("checkout bootstrap accepts only one app directory");
  return Object.freeze({ appDirectory: args[0] });
}

export function resolveCheckoutNpmInvocation(options = {}) {
  return resolveNpmInvocation(options);
}

export function runCheckoutBootstrap({
  root = ROOT,
  appDirectory = join(process.cwd(), DEFAULT_APP_DIRECTORY),
  node = process.execPath,
  nodeVersion = process.versions.node,
  npm = resolveCheckoutNpmInvocation({ execPath: node }),
  execute = runCommand,
  makeTemporaryDirectory = () => mkdtempSync(join(tmpdir(), "sytui-bootstrap-")),
} = {}) {
  assertSupportedNode(nodeVersion);
  assertPrerequisites(root);
  const appRoot = resolve(appDirectory);
  const temporaryDirectory = makeTemporaryDirectory();
  const packDirectory = join(temporaryDirectory, "packages");
  mkdirSync(packDirectory, { recursive: true });
  try {
    execute(npm.command, [...npm.args, "run", "build"], {
      cwd: root,
      label: "building the checkout",
    });
    execute(
      npm.command,
      [...npm.args, "--prefix", join(root, "packages", "sytui"), "run", "pack:check"],
      {
        cwd: root,
        label: "checking the packed facade",
      },
    );
    execute(node, [join(root, "packages", "sytui", "dist", "cli.js"), "starter", appRoot], {
      cwd: root,
      label: "creating the starter app",
    });

    const archives = [];
    for (const directory of LOCAL_PACKAGE_DIRECTORIES) {
      const packageDirectory = join(root, "packages", directory);
      execute(
        npm.command,
        [...npm.args, "--prefix", packageDirectory, "run", "build", "--silent"],
        {
          cwd: root,
          label: `building ${directory}`,
        },
      );
      const before = new Set(readdirSync(packDirectory));
      execute(
        npm.command,
        [...npm.args, "pack", "--ignore-scripts", "--pack-destination", packDirectory, "--silent"],
        {
          cwd: packageDirectory,
          label: `packing ${directory}`,
        },
      );
      archives.push(newArchives(packDirectory, before));
    }

    execute(
      npm.command,
      [
        ...npm.args,
        "--prefix",
        appRoot,
        "install",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--package-lock=false",
        "--no-save",
        ...archives,
      ],
      { cwd: root, label: "installing the offline package closure" },
    );
    execute(npm.command, [...npm.args, "--prefix", appRoot, "run", "check"], {
      cwd: root,
      label: "checking the packed consumer",
    });
    return appRoot;
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    const options = parseArguments();
    if (options.help === true) {
      process.stdout.write(HELP);
    } else {
      const appRoot = runCheckoutBootstrap({
        appDirectory: options.appDirectory ?? join(process.cwd(), DEFAULT_APP_DIRECTORY),
      });
      process.stdout.write(`sytui: checkout bootstrap passed (${appRoot})\n`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui: checkout bootstrap failed: ${message}\n`);
    process.exitCode = 1;
  }
}
