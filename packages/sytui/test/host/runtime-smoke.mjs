// Packed-consumer smoke for the native loader (D-16): installs the packed `sytui` tarball, loads the
// Node-API artifact through the bundled `sytui/testing` entry, and proves which package supplied it.
// First the tarball's own `dist/native`, then again with the staged `@sytui/native-<cell>` package
// installed beside it (the published layout). The deep native-session behaviour is covered in-repo
// by the host vitest suite and `native-slice-smoke.mjs`.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packagedClosureArchives } from "../../../../scripts/release/packaged-closure.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";

const VERIFY_SOURCE = String.raw`
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { sep } from "node:path";
import { createElement } from "react";

const { render } = await import("sytui/testing");
const { Text } = await import("sytui");
const expectedRoot = realpathSync(process.env.SYTUI_EXPECTED_NATIVE_ROOT);
const originalDlopen = process.dlopen;
const loaded = [];
process.dlopen = function (...args) {
  loaded.push(String(args[1]));
  return Reflect.apply(originalDlopen, process, args);
};
let result;
try {
  result = await render(createElement(Text, null, "native loader smoke"));
} finally {
  process.dlopen = originalDlopen;
}
assert.match(result.frame(), /native loader smoke/u);
await result.unmount();
assert.ok(loaded.length >= 1, "the bundled entry never loaded the Node-API artifact");
if (process.platform !== "win32") {
  assert.ok(
    loaded.every((path) => realpathSync(path).startsWith(expectedRoot + sep)),
    "native artifact came from " + loaded.join(", ") + ", expected " + expectedRoot,
  );
}
process.stdout.write("sytui-runtime: " + (process.versions.bun === undefined ? "node" : "bun") + " " + process.version + " packed loader passed (" + expectedRoot + ")\n");
process.exit(0);
`;

function packageTarball(directory, destination) {
  const output = execFileSync(
    NPM_COMMAND,
    ["pack", "--ignore-scripts", "--pack-destination", destination, "--json", "--loglevel=error"],
    { cwd: directory, encoding: "utf8", shell: process.platform === "win32" },
  );
  const filename = JSON.parse(output)[0]?.filename;
  if (typeof filename !== "string") {
    throw new Error(`sytui-runtime: npm pack returned no tarball for ${directory}`);
  }
  const tarball = join(destination, filename);
  if (!existsSync(tarball)) throw new Error(`sytui-runtime: missing packed ${directory}`);
  return tarball;
}

function runNpm(args, cwd) {
  execFileSync(NPM_COMMAND, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: {
      ...process.env,
      npm_config_audit: "false",
      npm_config_fund: "false",
      npm_config_loglevel: "error",
      npm_config_offline: "true",
      npm_config_progress: "false",
      npm_config_update_notifier: "false",
    },
  });
}

/**
 * The job's offline npm cache holds the tarballs `npm ci` fetched but no packuments, so a bare
 * resolve cannot find react or sytui's dependencies. Seed the consumer lockfile from the repository
 * lockfile (registry URL + integrity per package) so npm installs straight from that cache.
 */
function writeConsumerLock(consumerDirectory, variant) {
  const repository = JSON.parse(readFileSync(join(REPOSITORY_ROOT, "package-lock.json"), "utf8"));
  const packages = {};
  for (const [path, entry] of Object.entries(repository.packages)) {
    if (path.startsWith("node_modules/") && entry.link !== true) packages[path] = entry;
  }
  const sources = { sytui: PACKAGE_ROOT };
  if (variant.nativePackage !== undefined) sources[variant.nativePackage] = variant.nativeDirectory;
  for (const [name, dependency] of Object.entries(variant.dependencies)) {
    const { version, dependencies, optionalDependencies, peerDependencies, engines } = JSON.parse(
      readFileSync(join(sources[name], "package.json"), "utf8"),
    );
    packages[`node_modules/${name}`] = {
      version,
      resolved: dependency,
      dependencies,
      optionalDependencies,
      peerDependencies,
      engines,
    };
  }
  packages[""] = {
    name: "sytui-host-runtime-consumer",
    dependencies: { ...variant.dependencies, react: "19.3.0" },
  };
  writeFileSync(
    join(consumerDirectory, "package-lock.json"),
    `${JSON.stringify({ name: "sytui-host-runtime-consumer", lockfileVersion: 3, requires: true, packages }, null, 2)}\n`,
  );
}

/** The staged `native/<cell>` package matching this runtime, or `undefined` when none was built. */
function stagedNativePackage() {
  const config = JSON.parse(readFileSync(join(PACKAGE_ROOT, "native-artifacts.json"), "utf8"));
  const report = process.report?.getReport?.();
  const libc =
    process.platform !== "linux"
      ? null
      : typeof report?.header?.glibcVersionRuntime === "string"
        ? "gnu"
        : "musl";
  const cell = config.cells.find(
    (candidate) =>
      candidate.os === process.platform &&
      candidate.arch === process.arch &&
      candidate.libc === libc,
  );
  if (cell === undefined) return undefined;
  const directory = join(REPOSITORY_ROOT, "native", cell.id);
  const staged = join(directory, "dist/native");
  const hasArtifact =
    existsSync(staged) && readdirSync(staged).some((name) => name.endsWith(".node"));
  return hasArtifact ? { name: `@sytui/native-${cell.id}`, directory } : undefined;
}

const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-host-runtime-"));
try {
  const packsDirectory = join(temporaryDirectory, "packs");
  mkdirSync(packsDirectory);
  const closure =
    process.env.SYTUI_PACKAGED_CLOSURE_DIR === undefined
      ? undefined
      : packagedClosureArchives(process.env.SYTUI_PACKAGED_CLOSURE_DIR, ["sytui"]);
  const sytuiTarball = closure?.get("sytui") ?? packageTarball(PACKAGE_ROOT, packsDirectory);
  const native = stagedNativePackage();
  const variants = [{ label: "own", dependencies: { sytui: `file:${sytuiTarball}` } }];
  if (native === undefined) {
    process.stdout.write(
      "sytui-runtime: no staged native package for this runtime; own-root only\n",
    );
  } else {
    variants.push({
      label: native.name,
      dependencies: {
        sytui: `file:${sytuiTarball}`,
        [native.name]: `file:${packageTarball(native.directory, packsDirectory)}`,
      },
      nativePackage: native.name,
      nativeDirectory: native.directory,
    });
  }

  for (const variant of variants) {
    const consumerDirectory = join(
      temporaryDirectory,
      `consumer-${variant.label.replaceAll("/", "-")}`,
    );
    mkdirSync(consumerDirectory);
    writeFileSync(
      join(consumerDirectory, "package.json"),
      `${JSON.stringify(
        {
          name: "sytui-host-runtime-consumer",
          private: true,
          type: "module",
          dependencies: { ...variant.dependencies, react: "19.3.0" },
        },
        null,
        2,
      )}\n`,
    );
    writeConsumerLock(consumerDirectory, variant);
    runNpm(
      ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--offline", "--loglevel=error"],
      consumerDirectory,
    );
    const modules = join(consumerDirectory, "node_modules");
    const expectedRoot = realpathSync(
      variant.nativePackage === undefined
        ? join(modules, "sytui")
        : join(modules, variant.nativePackage),
    );
    writeFileSync(join(consumerDirectory, "verify.mjs"), VERIFY_SOURCE);
    const result = spawnSync(process.execPath, ["verify.mjs"], {
      cwd: consumerDirectory,
      stdio: "inherit",
      env: { ...process.env, SYTUI_EXPECTED_NATIVE_ROOT: expectedRoot },
      windowsHide: true,
    });
    if (result.error !== undefined) throw result.error;
    assert.equal(result.status, 0, `packed loader smoke failed for ${variant.label}`);
  }
} finally {
  rmSync(temporaryDirectory, { recursive: true, force: true });
}
