import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fetchGnuToolchain } from "./fetch-gnu-toolchain.mjs";

const digestOf = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

function registry(context) {
  const root = mkdtempSync(join(tmpdir(), "sytui-fetch-gnu-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "image/usr/bin"), { recursive: true });
  writeFileSync(join(root, "image/usr/bin/gcc"), "compiler");
  writeFileSync(join(root, "image/usr/bin/curl"), "not listed");
  const archive = join(root, "layer.tar.gz");
  assert.equal(spawnSync("tar", ["-czf", archive, "-C", join(root, "image"), "usr"]).status, 0);
  const layer = readFileSync(archive);
  const manifest = Buffer.from(
    JSON.stringify({ layers: [{ digest: digestOf(layer), size: layer.length }] }),
  );
  const served = { layer };
  return {
    root,
    served,
    producer: {
      image: `registry.test/pinned/image@${digestOf(manifest)}`,
      archivePaths: ["usr/bin/gcc", "usr/lib/absent"],
      platform: "amd64",
    },
    fetch: async (url) => {
      if (url.includes("/v2/auth")) return new Response('{"token":"anonymous"}');
      return new Response(url.includes("/manifests/") ? manifest : served.layer);
    },
  };
}

void test("only the listed paths are unpacked", async (context) => {
  const { root, producer, fetch } = registry(context);
  const destination = join(root, "closure");
  await fetchGnuToolchain({ destination, producer, fetch, log: () => {} });
  assert.equal(readFileSync(join(destination, "usr/bin/gcc"), "utf8"), "compiler");
  assert.equal(existsSync(join(destination, "usr/bin/curl")), false);
});

void test("a layer that does not match its digest is refused before unpacking", async (context) => {
  const { root, served, producer, fetch } = registry(context);
  served.layer = Buffer.from(served.layer);
  served.layer[served.layer.length - 1] ^= 1;
  const destination = join(root, "closure");
  await assert.rejects(
    fetchGnuToolchain({ destination, producer, fetch, log: () => {} }),
    /layer digest mismatch/u,
  );
  assert.equal(existsSync(join(destination, "usr")), false);
});
