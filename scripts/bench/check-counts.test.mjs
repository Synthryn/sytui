import assert from "node:assert/strict";
import { test } from "node:test";

import { countDifferences, profileCounts, staleReport } from "./check-counts.mjs";

void test("a second paint per key is a difference; output bytes get two percent", () => {
  const accepted = { counter: { frames: 11, outputBytes: 1000 } };
  const host = { sameHost: true };
  assert.deepEqual(
    countDifferences({ counter: { frames: 11, outputBytes: 1019 } }, accepted, host),
    [],
  );
  assert.deepEqual(
    countDifferences({ counter: { frames: 21, outputBytes: 1100 } }, accepted, host),
    ["counter frames: 11 -> 21", "counter outputBytes: 1000 -> 1100"],
  );
});

void test("one empty frame more is no difference, one more operation is", () => {
  const accepted = { list: { frames: 12, reactCommits: 24, encodedBytes: 55260, ops: 756 } };
  const host = { sameHost: true };
  const measured = { frames: 13, reactCommits: 25, encodedBytes: 55279, ops: 756 };
  assert.deepEqual(countDifferences({ list: measured }, accepted, host), []);
  assert.deepEqual(countDifferences({ list: { ...measured, ops: 757 } }, accepted, host), [
    "list ops: 756 -> 757",
  ]);
  assert.deepEqual(countDifferences({ list: { ...measured, frames: 14 } }, accepted, host), [
    "list frames: 12 -> 14",
  ]);
});

void test("a row or count missing on either side fails", () => {
  const differences = countDifferences(
    { added: { ops: 1 } },
    { gone: { ops: 2 } },
    { sameHost: true },
  );
  assert.deepEqual(differences, ["added ops: none -> 1", "gone ops: 2 -> none"]);
});

void test("allocations are compared on the recording host only", () => {
  const accepted = { "frame stream": { frameAllocBytesP95: 10 } };
  const measured = { "frame stream": { frameAllocBytesP95: 20 } };
  assert.equal(countDifferences(measured, accepted, { sameHost: false }).length, 0);
  assert.equal(countDifferences(measured, accepted, { sameHost: true }).length, 1);
});

void test("allocations may move by a run's noise, not by a tenth of a percent", () => {
  const accepted = { "frame stream": { frameAllocBytesP95: 6_608_579 } };
  const run = (bytes) => ({ "frame stream": { frameAllocBytesP95: bytes } });
  const host = { sameHost: true };
  assert.deepEqual(countDifferences(run(6_609_283), accepted, host), []);
  assert.equal(countDifferences(run(6_615_200), accepted, host).length, 1);
});

const record = (ops) =>
  JSON.stringify({
    event: "sytui.profile.frame",
    ops,
    nodes: 1,
    encoded_bytes: 5,
    react_commits: 1,
    components_rendered: 2,
  });

void test("profile records add up per frame", () => {
  assert.deepEqual(profileCounts(`${record(2)}\nnot json\n${record(3)}\n`), {
    frames: 2,
    ops: 5,
    nodes: 2,
    encodedBytes: 10,
    reactCommits: 2,
    rendered: 4,
  });
});

void test("a stale counts file is reported with the command that accepts the new values", () => {
  const report = staleReport(["counter frames: 11 -> 21"]);
  assert.match(report, /^counts: counter frames: 11 -> 21$/mu);
  assert.match(report, /counts\.json does not match this build.*pnpm run check:counts --write/u);
});
