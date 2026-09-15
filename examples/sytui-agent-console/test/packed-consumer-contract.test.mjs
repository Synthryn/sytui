import assert from "node:assert/strict";
import { mkdtemp, mkdir, symlink, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  assertExactInternalPins,
  assertLocalLockfile,
  assertManifestMatches,
  assertNoLoaderEnvironment,
  assertPathWithin,
  assertTrustedFile,
  inspectInstalledTree,
} from "./packed-consumer-contract.mjs";

void test("rejects loader injection from inherited environment", () => {
  assert.throws(
    () => assertNoLoaderEnvironment({ NODE_OPTIONS: "--require forged-loader.mjs" }),
    /NODE_OPTIONS/u,
  );
  assert.throws(() => assertNoLoaderEnvironment({ NODE_PATH: "/tmp/forged" }), /NODE_PATH/u);
});

void test("rejects a forged executable path instead of consulting PATH", () => {
  assert.throws(
    () =>
      assertTrustedFile("/tmp/forged-git", "git", {
        realpath: (candidate) => candidate,
        stat: () => ({ isFile: () => false }),
      }),
    /regular file/u,
  );
});

void test("rejects forged archive paths and manifest drift", () => {
  assert.throws(() => assertPathWithin("/tmp/consumer", "/tmp/forged.tgz", "archive"), /escapes/u);
  assert.throws(
    () =>
      assertManifestMatches(
        "sytui",
        { name: "sytui", version: "0.0.0" },
        { name: "sytui", version: "9.9.9" },
      ),
    /manifest differs/u,
  );
});

void test("rejects non-exact internal pins and forged lock resolutions", () => {
  assert.throws(
    () =>
      assertExactInternalPins(
        new Map([
          ["@sytui/core", { name: "@sytui/core", version: "0.0.0", dependencies: {} }],
          [
            "sytui",
            { name: "sytui", version: "0.0.0", dependencies: { "@sytui/core": "file:../forged" } },
          ],
        ]),
      ),
    /non-exact/u,
  );
  assert.throws(
    () =>
      assertLocalLockfile({
        consumerRoot: "/tmp/consumer",
        nodeModulesRoot: "/tmp/consumer/node_modules",
        lockfile: {
          lockfileVersion: 3,
          packages: {
            "": { dependencies: { sytui: "file:../forged.tgz" } },
          },
        },
        archivePaths: new Set(["/tmp/consumer/packs/sytui.tgz"]),
      }),
    /outside its pack set/u,
  );
  assert.throws(
    () =>
      assertLocalLockfile({
        consumerRoot: "/tmp/consumer",
        nodeModulesRoot: "/tmp/consumer/node_modules",
        lockfile: {
          lockfileVersion: 3,
          packages: {
            "": { dependencies: {} },
            "node_modules/nested": { link: true },
          },
        },
        archivePaths: new Set(),
      }),
    /package link/u,
  );
});

void test("rejects a nested installed symlink escaping node_modules", async () => {
  const root = await mkdtemp(join(tmpdir(), "sytui-packed-contract-"));
  try {
    const nodeModules = join(root, "node_modules");
    await mkdir(nodeModules, { recursive: true });
    await writeFile(join(root, "outside.json"), "{}");
    await symlink(join(root, "outside.json"), join(nodeModules, "forged-link"));
    await assert.rejects(() => inspectInstalledTree(nodeModules), /escapes/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
