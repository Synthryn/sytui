import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const SCRIPT = resolve(import.meta.dirname, "ci-require-runtime-receipts.mjs");
const PARTITIONS = {
  host: ["runtime-host", "runtime-slice"],
  showcase: ["runtime-showcase"],
  authority: ["runtime-authority"],
};
const memory = { currentBytes: 1, peakBytes: 2, events: { oom: 0 } };

function writeReceipts(root, mutate = () => {}) {
  for (const runtime of ["node", "bun"]) {
    for (const [partition, stages] of Object.entries(PARTITIONS)) {
      const directory = join(root, `sytui-stage-runtime-linux-x64-gnu-${runtime}-${partition}`);
      mkdirSync(directory, { recursive: true });
      for (const stage of stages) {
        const records = [
          { stage, event: "start", elapsedMilliseconds: 0, memory },
          {
            stage,
            event: "end",
            elapsedMilliseconds: 5,
            memory,
            outcome: "passed",
            status: 0,
            signal: null,
            error: null,
          },
        ];
        mutate(records, runtime, stage);
        writeFileSync(
          join(directory, `${stage}.jsonl`),
          `${records.map((record) => JSON.stringify(record)).join("\n")}\n`,
        );
      }
    }
  }
}

function run(root, result = "success") {
  return spawnSync(process.execPath, [SCRIPT, root], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, RUNTIME_PARTITION_RESULT: result },
  });
}

void test("accepts exactly the complete passed receipt set", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-runtime-receipts-"));
  try {
    writeReceipts(root);
    const accepted = run(root);
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.deepEqual(JSON.parse(accepted.stdout), { completedStages: 8, partitions: 6 });
    assert.notEqual(run(root, "failure").status, 0, "a failed partition job must fail the proof");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("rejects failed stages and missing partitions", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-runtime-receipts-"));
  try {
    writeReceipts(root, (records, runtime, stage) => {
      if (runtime === "bun" && stage === "runtime-slice") records[1].outcome = "failed";
    });
    assert.notEqual(run(root).status, 0);
    rmSync(root, { recursive: true, force: true });
    writeReceipts(root);
    rmSync(join(root, "sytui-stage-runtime-linux-x64-gnu-bun-authority"), { recursive: true });
    assert.notEqual(run(root).status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
