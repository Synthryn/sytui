import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildStyleBundle } from "./build-style-bundle.mjs";

const HASH_OFFSET = 14_695_981_039_346_656_037n;
const HASH_PRIME = 1_099_511_628_211n;

void test("style bundle builds once and reuses unchanged source inputs", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-build-"));
  const source = join(root, "src.ts");
  const output = join(root, "dist", "style-bundle.bin");
  const metadata = join(root, "dist", "style-bundle.json");
  const cacheDirectory = join(root, "cache");
  writeFileSync(source, 'const classes = "p-1";\n');
  let invocations = 0;
  const run = ({ output: path }) => {
    invocations += 1;
    writeFileSync(path, validBundle());
  };
  try {
    const first = buildStyleBundle({ root, output, metadata, cacheDirectory, run });
    assert.equal(first.rebuilt, true);
    assert.equal(invocations, 1);
    const second = buildStyleBundle({ root, output, metadata, cacheDirectory, run });
    assert.equal(second.rebuilt, false);
    assert.equal(invocations, 1);

    writeFileSync(source, 'const classes = "p-2";\n');
    const third = buildStyleBundle({ root, output, metadata, cacheDirectory, run });
    assert.equal(third.rebuilt, true);
    assert.equal(invocations, 2);
    assert.equal(readFileSync(output).subarray(0, 4).toString("ascii"), "SYTB");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a corrupted cached bundle is rejected and rebuilt", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-style-build-"));
  const output = join(root, "dist", "style-bundle.bin");
  const metadata = join(root, "dist", "style-bundle.json");
  const cacheDirectory = join(root, "cache");
  writeFileSync(join(root, "source.ts"), 'const classes = "p-1";\n');
  let invocations = 0;
  const run = ({ output: path }) => {
    invocations += 1;
    writeFileSync(path, validBundle());
  };
  try {
    buildStyleBundle({ root, output, metadata, cacheDirectory, run });
    writeFileSync(join(cacheDirectory, "style-bundle.bin"), Buffer.from("bad"));
    const result = buildStyleBundle({ root, output, metadata, cacheDirectory, run });
    assert.equal(result.rebuilt, true);
    assert.equal(invocations, 2);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

function validBundle() {
  const bytes = Buffer.from([0x53, 0x59, 0x54, 0x42, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  let checksum = HASH_OFFSET;
  for (const byte of bytes.subarray(0, -8)) {
    checksum = ((checksum ^ BigInt(byte)) * HASH_PRIME) & 0xffff_ffff_ffff_ffffn;
  }
  bytes.writeBigUInt64LE(checksum, bytes.length - 8);
  return bytes;
}
