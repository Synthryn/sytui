import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { assertNativeAggregateCandidate } from "./release-check.mjs";
import { writeAggregateCandidate, writeMinimalReleaseFixture } from "./release-check-fixture.mjs";

const ROOT = resolve(import.meta.dirname, "..");

void test("rejects stale aggregate checksum records and checksum files", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const outputDirectory = join(fixture, "packages/sytui-host-node/dist/native");
    const checksumsPath = join(outputDirectory, "checksums.json");
    const checksums = JSON.parse(readFileSync(checksumsPath, "utf8"));
    checksums.cells[0].sha256 = "b".repeat(64);
    writeFileSync(checksumsPath, `${JSON.stringify(checksums)}\n`);
    assert.throws(() => assertNativeAggregateCandidate(fixture), /checksum is stale/u);

    const config = JSON.parse(
      readFileSync(join(ROOT, "packages/sytui-host-node/native-artifacts.json"), "utf8"),
    );
    assert.equal(config.cells.length > 0, true);
    writeAggregateCandidate(fixture);
    const cell = config.cells[0];
    assert.ok(cell);
    const checksumPath = join(fixture, "packages/sytui-host-node", cell.artifact) + ".sha256";
    writeFileSync(checksumPath, "stale\n");
    assert.throws(() => assertNativeAggregateCandidate(fixture), /checksum file is stale/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
