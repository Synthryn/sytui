import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const PACKAGES = [
  ["@sytui/spec", resolve(REPOSITORY_ROOT, "packages/sytui-spec")],
  ["@sytui/core", resolve(REPOSITORY_ROOT, "packages/sytui-core")],
  ["@sytui/host-node", PACKAGE_ROOT],
];
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const PACKED_HOST_SEGMENT = JSON.stringify(`${sep}node_modules${sep}@sytui${sep}host-node${sep}`);

const VERIFY_SOURCE = String.raw`
import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const host = await import("@sytui/host-node");
const resolvedEntry = fileURLToPath(await import.meta.resolve("@sytui/host-node"));
const packageRoot = realpathSync(dirname(dirname(resolvedEntry)));
const artifactPath = fileURLToPath(host.nativeArtifactUrl());

assert.ok(
  realpathSync(resolvedEntry).includes(${PACKED_HOST_SEGMENT}),
  "host import escaped the packed consumer",
);
assert.equal(host.NATIVE_BUILD_CONFIGURATION.artifact, "dist/native/sytui-napi.node");
assert.equal(host.NATIVE_BUILD_CONFIGURATION.crate, "sytui-napi");
assert.equal(host.NATIVE_BUILD_CONFIGURATION.packageName, "@sytui/host-node");
assert.equal(artifactPath, join(packageRoot, "dist/native/sytui-napi.node"));
assert.equal(existsSync(artifactPath), true, "packed consumer omitted the Node-API artifact");

const binding = host.loadNativeBinding();
assert.deepEqual(Object.keys(binding).toSorted(), ["NativeSession", "create"]);
assert.equal(host.selectHostEngine(), "native");
assert.throws(
  () => host.selectHostEngine({ engine: "typescript" }),
  (error) => error?.code === "SYTUI_NATIVE_ENGINE_MIGRATION_ONLY",
);

const sessions = [host.createNativeSession(), binding.create(), new binding.NativeSession()];
for (const session of sessions) {
  assert.equal(session.isDisposed(), false);
  session.dispose();
  assert.equal(session.isDisposed(), true);
  assert.throws(
    () => session.dispose(),
    (error) =>
      error?.message.includes("SYTUI_NAPI_INVALID_STATE") &&
      error?.message.includes("native session is already disposed"),
  );
}

const missingArtifact = join(packageRoot, "dist/native/missing.node");
assert.throws(
  () => host.loadNativeBinding({ artifactPath: missingArtifact }),
  (error) =>
    error?.code === "SYTUI_NATIVE_ARTIFACT_MISSING" && error?.artifactPath === missingArtifact,
);
assert.throws(
  () => host.loadNativeBinding({ artifactPath: new URL("data:text/plain,invalid") }),
  (error) => error?.code === "SYTUI_NATIVE_ARTIFACT_INVALID",
);

process.stdout.write(
  "sytui-runtime: " +
    (process.versions.bun === undefined ? "node" : "bun") +
    " " +
    process.version +
    " packed Node-API session passed" +
    String.fromCharCode(10),
);
`;

function packageTarball(directory, destination) {
  const output = execFileSync(
    NPM_COMMAND,
    ["pack", "--ignore-scripts", "--pack-destination", destination, "--json", "--loglevel=error"],
    { cwd: directory, encoding: "utf8" },
  );
  const records = JSON.parse(output);
  const filename = records[0]?.filename;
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

const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-host-runtime-"));
try {
  const packsDirectory = join(temporaryDirectory, "packs");
  const consumerDirectory = join(temporaryDirectory, "consumer");
  mkdirSync(packsDirectory);
  mkdirSync(consumerDirectory);
  const tarballs = new Map();
  for (const [name, directory] of PACKAGES) {
    tarballs.set(name, packageTarball(directory, packsDirectory));
  }

  writeFileSync(
    join(consumerDirectory, "package.json"),
    `${JSON.stringify(
      {
        name: "sytui-host-runtime-consumer",
        private: true,
        type: "module",
        dependencies: Object.fromEntries(
          PACKAGES.map(([name]) => [name, `file:${tarballs.get(name)}`]),
        ),
      },
      null,
      2,
    )}\n`,
  );
  runNpm(
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      "--offline",
      "--loglevel=error",
    ],
    consumerDirectory,
  );
  const consumerNodeModules = realpathSync(join(consumerDirectory, "node_modules"));
  const installedHost = realpathSync(join(consumerNodeModules, "@sytui/host-node"));
  assert.equal(relative(consumerNodeModules, installedHost).startsWith(`@sytui${sep}`), true);
  writeFileSync(join(consumerDirectory, "verify.mjs"), VERIFY_SOURCE);

  const result = spawnSync(process.execPath, ["verify.mjs"], {
    cwd: consumerDirectory,
    stdio: "inherit",
    env: process.env,
    windowsHide: true,
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
} finally {
  rmSync(temporaryDirectory, { recursive: true, force: true });
}
