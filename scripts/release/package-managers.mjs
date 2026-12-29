#!/usr/bin/env node
// Installs the staged tarballs of `npm-stage.mjs` the ways `npm-stage.mjs verify` does not:
//   pnpm        installs, draws a frame, and locks every platform package, so a lockfile written on
//               one platform installs on the others
//   wrong-node  on a Node outside the supported range the platform package is still installed and
//               loading names the range
//   yarn-pnp    Yarn Plug'n'Play installs and draws a frame
//
//   node scripts/release/package-managers.mjs <tarball directory> [pnpm] [wrong-node] [yarn-pnp]
//
// Third-party dependencies and the package managers come from the public registry.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PUBLISHED_CELLS } from "./npm-stage.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const MAIN_NAME = "@synthryn/sytui";
const YARN = "yarn@4.19.0";
/** A release line between two supported ones. */
const UNSUPPORTED_NODE = "node@23.11.1";
const PROBE_TEXT = "consumer frame ok";
const PROBE = `
const { createElement } = await import("react");
const { render } = await import("${MAIN_NAME}/testing");
const view = await render(createElement("text", null, "${PROBE_TEXT}"), { columns: 40, rows: 4 });
const frame = view.frame();
await view.unmount();
process.exit(frame.includes("${PROBE_TEXT}") ? 0 : 1);
`;

const { version, devDependencies } = JSON.parse(
  readFileSync(join(ROOT, "packages/sytui/package.json"), "utf8"),
);
const { packageManager } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

function run(command, args, cwd, { capture = false } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: capture ? "pipe" : "inherit",
    env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" },
  });
  if (result.error !== undefined) throw result.error;
  return result;
}

function succeed(command, args, cwd) {
  const { status } = run(command, args, cwd);
  if (status !== 0) throw new Error(`${command} ${args.join(" ")} failed with ${status}`);
}

/** Package name to tarball path for the main package and every native one in `directory`. */
export function stagedTarballs(directory) {
  const files = new Set(readdirSync(directory));
  const names = [MAIN_NAME, ...PUBLISHED_CELLS.map((cell) => `${MAIN_NAME}-${cell}`)];
  return Object.fromEntries(
    names.flatMap((name) => {
      const file = `${name.slice(1).replace("/", "-")}-${version}.tgz`;
      return files.has(file) ? [[name, `file:${join(directory, file)}`]] : [];
    }),
  );
}

/** The staged platform packages a lockfile does not name. */
export function unlocked(lockfile, tarballs) {
  return Object.keys(tarballs).filter((name) => name !== MAIN_NAME && !lockfile.includes(name));
}

function consumer(tarballs, extra, files, check) {
  const directory = mkdtempSync(join(tmpdir(), "sytui-package-manager-"));
  try {
    const manifest = {
      name: "sytui-consumer",
      private: true,
      type: "module",
      dependencies: { [MAIN_NAME]: tarballs[MAIN_NAME], react: devDependencies.react },
      ...extra,
    };
    writeFileSync(join(directory, "package.json"), JSON.stringify(manifest));
    writeFileSync(join(directory, "probe.mjs"), PROBE);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
    check(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** The tarballs are on no registry yet, so platform packages resolve to their files. */
const natives = (tarballs) =>
  Object.fromEntries(Object.entries(tarballs).filter(([name]) => name !== MAIN_NAME));

function pnpmProject(tarballs, check) {
  const overrides = Object.entries(natives(tarballs))
    .map(([name, file]) => `  ${JSON.stringify(name)}: ${JSON.stringify(file)}\n`)
    .join("");
  consumer(
    tarballs,
    { packageManager },
    { "pnpm-workspace.yaml": `overrides:\n${overrides}` },
    (directory) => {
      succeed("corepack", ["pnpm", "install", "--ignore-scripts"], directory);
      check(directory);
    },
  );
}

const CHECKS = {
  pnpm(tarballs) {
    pnpmProject(tarballs, (directory) => {
      const missing = unlocked(readFileSync(join(directory, "pnpm-lock.yaml"), "utf8"), tarballs);
      if (missing.length > 0) throw new Error(`the lockfile lacks ${missing.join(", ")}`);
      succeed(process.execPath, ["probe.mjs"], directory);
    });
  },
  "wrong-node"(tarballs) {
    pnpmProject(tarballs, (directory) => {
      const { status, stdout, stderr } = run(
        "npx",
        ["--yes", `--package=${UNSUPPORTED_NODE}`, "--", "node", "probe.mjs"],
        directory,
        { capture: true },
      );
      const output = `${stdout}${stderr}`;
      if (status === 0 || !output.includes("outside the native API range")) {
        throw new Error(`${UNSUPPORTED_NODE} did not name the supported range:\n${output}`);
      }
    });
  },
  "yarn-pnp"(tarballs) {
    consumer(
      tarballs,
      { packageManager: YARN, resolutions: natives(tarballs) },
      { ".yarnrc.yml": "nodeLinker: pnp\nenableImmutableInstalls: false\n", "yarn.lock": "" },
      (directory) => {
        succeed("corepack", ["yarn", "install"], directory);
        succeed("corepack", ["yarn", "node", "probe.mjs"], directory);
      },
    );
  },
};

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const [directory, ...wanted] = process.argv.slice(2);
  try {
    if (directory === undefined || wanted.some((name) => !Object.hasOwn(CHECKS, name))) {
      throw new Error(
        "usage: package-managers.mjs <tarball directory> [pnpm] [wrong-node] [yarn-pnp]",
      );
    }
    const tarballs = stagedTarballs(resolve(directory));
    if (tarballs[MAIN_NAME] === undefined)
      throw new Error(`no ${MAIN_NAME} tarball in ${directory}`);
    for (const name of wanted.length > 0 ? wanted : Object.keys(CHECKS)) {
      console.log(`package-managers: ${name}`);
      CHECKS[name](tarballs);
    }
    console.log("package-managers: passed");
  } catch (error) {
    console.error(`package-managers: ${error.message}`);
    process.exitCode = 1;
  }
}
