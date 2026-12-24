import assert from "node:assert/strict";
import test from "node:test";
import {
  aaSpread,
  chunkBatches,
  deltaPercent,
  gate,
  pairedDelta,
  parseArgs,
  percentile,
  sceneOperations,
  summarize,
} from "./completion.mjs";

const MAX_RECORDS = 4096;

void test("parseArgs takes repeats from the campaign variable and rejects bad input", () => {
  assert.equal(parseArgs([], { SYTUI_BENCH_COMPLETION_REPEATS: "7" }).repeats, 7);
  assert.equal(parseArgs(["--repeats", "3"], { SYTUI_BENCH_COMPLETION_REPEATS: "7" }).repeats, 3);
  assert.deepEqual(parseArgs(["--sizes", "100,5000"]).sizes, [100, 5000]);
  assert.throws(() => parseArgs(["--bogus", "1"]), /unknown argument/);
  assert.throws(() => parseArgs(["--out"]), /needs a value/);
  assert.throws(() => parseArgs(["--samples", "0"]), /at least 1/);
  assert.throws(() => parseArgs(["--sizes", "2"]), /between 3 and 20000/);
  assert.throws(() => parseArgs([], { SYTUI_BENCH_COMPLETION_REPEATS: "many" }), /repeats/);
});

void test("percentile is nearest-rank and leaves its input alone", () => {
  const values = Array.from({ length: 100 }, (_, index) => 100 - index);
  assert.equal(percentile(values, 0.5), 50);
  assert.equal(percentile(values, 0.95), 95);
  assert.equal(percentile([4, 2, 9], 0.95), 9);
  assert.equal(values[0], 100, "the caller's order is untouched");
  assert.throws(() => percentile([], 0.5), /empty/);
});

void test("scenes contain exactly the requested node count under sections", () => {
  for (const size of [100, 1000, 5000]) {
    const { operations, leaves } = sceneOperations(size);
    const created = operations.filter((operation) => operation.kind.startsWith("create-"));
    assert.equal(created.length, size, `${size}-node scene creates ${size} nodes`);
    const ids = new Set(created.map((operation) => operation.handle.node));
    assert.equal(ids.size, size, "node ids are unique");
    assert.equal(leaves.length, created.filter((item) => item.kind === "create-text").length);
    const sections = new Set(
      created.filter((item) => item.kind === "create-view").map((item) => item.handle.node),
    );
    for (const operation of created.filter((item) => item.kind === "create-text"))
      assert.ok(sections.has(operation.parent.node), "every text leaf sits under a section view");
  }
});

void test("chunked scene batches stay within the protocol record limit and keep every operation", () => {
  const { operations } = sceneOperations(5000);
  const batches = chunkBatches(operations, 10n);
  assert.ok(batches.length > 1, "a 5000-node scene cannot fit one batch");
  assert.deepEqual(
    batches.map((batch) => batch.transaction),
    batches.map((_, index) => 10n + BigInt(index)),
  );
  for (const batch of batches) {
    assert.ok(batch.operations.length <= MAX_RECORDS);
    const last = batch.operations.at(-1);
    assert.deepEqual(last, { kind: "commit", transaction: batch.transaction });
  }
  assert.equal(
    batches.reduce((total, batch) => total + batch.operations.length - 1, 0),
    operations.length,
  );
});

function sample(wallNs, submitNs, waitNs, drainNs, cpuMicros, receipt = null) {
  return { wallNs, submitNs, waitNs, drainNs, cpuMicros, receipt };
}

void test("summaries separate Node submit/wait/drain shares from Rust receipt phases", () => {
  const phases = Object.fromEntries(
    ["apply", "style", "layout", "composition", "damage", "output", "receipt", "scheduling"].map(
      (phase, index) => [`${phase}Micros`, index + 1],
    ),
  );
  const receipt = { ...phases, totalMicros: 36 };
  const summary = summarize([
    sample(1000, 100, 700, 150, 5, receipt),
    sample(1000, 100, 700, 150, 7, receipt),
  ]);
  const { submit, wait, drain, untimedWithinWall } = summary.nodeShares;
  assert.deepEqual([submit, wait, drain], [0.1, 0.7, 0.15]);
  assert.ok(Math.abs(untimedWithinWall - 0.05) < 1e-9, "the remainder of the wall is untimed");
  assert.equal(summary.rust.totalMicrosP50, 36);
  assert.equal(summary.rust.phaseMicrosP50.layout, 3);
  assert.equal(summary.rust.unmeasuredResidualMicrosP50, 700 / 1000 - 36);
  assert.equal(summarize([sample(10, 1, 1, 1, 1)]).rust, null, "an unarmed mode has no Rust side");
});

const run = (candidate, reference) => ({
  candidate: [sample(candidate, 0, 0, 0, candidate)],
  reference: [sample(reference, 0, 0, 0, reference)],
});

void test("paired deltas use the median of per-repeat p95 deltas, so one noisy repeat cannot fail the gate", () => {
  const quiet = [run(100, 100), run(101, 100), run(100.5, 100), run(300, 100), run(99, 100)];
  const paired = pairedDelta(quiet, "candidate", "reference", "cpuMicros");
  assert.deepEqual(paired.perRepeat, [0, 1, 0.5, 200, -1]);
  assert.equal(paired.medianP95DeltaPercent, 0.5);
  assert.equal(deltaPercent(110, 100), 10);
});

const sizes = (delta) => ({
  100: { disarmedVersusBaseline: { cpu: { medianP95DeltaPercent: delta } } },
});

void test("the gate fails above one percent and is explicit when no baseline exists", () => {
  assert.equal(gate({ sizes: sizes(0.9) }, true).status, "pass");
  assert.equal(gate({ sizes: sizes(1.1) }, true).status, "fail");
  assert.equal(gate({ sizes: sizes(-5) }, true).status, "pass", "faster than baseline passes");
  assert.equal(gate({ sizes: {} }, false).status, "not-evaluated");
});

void test("the gate judges above twice the spread of the artifact against itself", () => {
  const noisy = aaSpread({ sizes: { ...sizes(-3), 1000: sizes(2)[100] } });
  assert.equal(noisy, 3);
  assert.equal(gate({ sizes: sizes(5.9) }, true, noisy).status, "pass");
  assert.equal(gate({ sizes: sizes(6.1) }, true, noisy).status, "fail");
  assert.equal(parseArgs(["--aa", "--aa-spread", "3"]).aaSpread, 3);
});
