import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

const lockfileWithEntry = (entry) => ({
  lockfileVersion: 3,
  packages: {
    "": { dependencies: { "@synthryn/sytui": "file:sytui.tgz" } },
    "node_modules/@synthryn/sytui": entry,
  },
});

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
        "@synthryn/sytui",
        { name: "@synthryn/sytui", version: "0.0.0" },
        { name: "@synthryn/sytui", version: "9.9.9" },
      ),
    /manifest differs/u,
  );
});

void test("rejects non-exact internal pins and forged lock resolutions", () => {
  assert.throws(
    () =>
      assertExactInternalPins(
        new Map([
          ["@synthryn/sytui", { name: "@synthryn/sytui", version: "0.0.0", dependencies: {} }],
          [
            "sytui-showcase",
            {
              name: "sytui-showcase",
              version: "0.1.0",
              dependencies: { "@synthryn/sytui": "file:../forged" },
            },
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
            "": { dependencies: { "@synthryn/sytui": "file:../forged.tgz" } },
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

void test("requires every lock entry to resolve to its exact archive and integrity", async () => {
  const root = await mkdtemp(join(tmpdir(), "sytui-packed-lock-"));
  try {
    const nodeModules = join(root, "node_modules");
    const archive = join(root, "sytui.tgz");
    await mkdir(nodeModules, { recursive: true });
    await writeFile(archive, "archive");
    const canonicalArchive = join(root, "sytui.tgz");
    const integrity = `sha512-${createHash("sha512").update("archive").digest("base64")}`;
    const context = {
      consumerRoot: root,
      nodeModulesRoot: nodeModules,
      archivePaths: new Set([canonicalArchive]),
      archiveIntegrities: new Map([[canonicalArchive, integrity]]),
      archivePackages: new Map([[canonicalArchive, { name: "@synthryn/sytui", version: "0.0.0" }]]),
    };
    assert.throws(
      () =>
        assertLocalLockfile({
          ...context,
          lockfile: lockfileWithEntry({ integrity, version: "0.0.0" }),
        }),
      /resolution is invalid/u,
    );
    assert.throws(
      () =>
        assertLocalLockfile({
          ...context,
          lockfile: lockfileWithEntry({ resolved: "file:sytui.tgz", version: "0.0.0" }),
        }),
      /no expected integrity|integrity changed/u,
    );
    assert.throws(
      () =>
        assertLocalLockfile({
          ...context,
          lockfile: {
            lockfileVersion: 3,
            packages: {
              "": { dependencies: { "@synthryn/sytui": "file:sytui.tgz" } },
              "node_modules/sytui-other": {
                resolved: "file:sytui.tgz",
                integrity,
                version: "0.0.0",
              },
            },
          },
        }),
      /archive package differs/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
