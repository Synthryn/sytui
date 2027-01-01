import assert from "node:assert/strict";
import { test } from "node:test";
import { createProbeResponder } from "../../../packages/sytui/src/testing-kitty-responder.ts";
import { answerStands } from "./screen.mjs";
import { checkBudget, inputFrameTotals, measureBursts, parseBudget, summarize } from "./stats.mjs";

void test("summarize reports n, p50, p95 and max over unsorted input", () => {
  const values = Array.from({ length: 21 }, (_, index) => (20 - index) * 10);
  assert.deepEqual(summarize(values), { n: 21, p50: 100, p95: 190, max: 200 });
  assert.equal(summarize([]), null);
});

void test("measureBursts owns chunks up to the next send and ends a burst at a 50 ms gap", () => {
  const chunks = [
    { ms: 105, bytes: 10 },
    { ms: 130, bytes: 5 },
    { ms: 200, bytes: 7 },
    { ms: 520, bytes: 3 },
  ];
  assert.deepEqual(measureBursts(chunks, [100, 500]), [
    { firstMs: 5, burstEndMs: 30, bytes: 15 },
    { firstMs: 20, burstEndMs: 20, bytes: 3 },
  ]);
  assert.deepEqual(measureBursts([], [100]), [{ firstMs: null, burstEndMs: null, bytes: 0 }]);
});

void test("parseBudget accepts bare and metric-qualified limits and rejects the rest", () => {
  assert.deepEqual(parseBudget("p50=33,burstEnd.p95=80.5"), [
    { metric: "firstByte", limit: "p50", max: 33 },
    { metric: "burstEnd", limit: "p95", max: 80.5 },
  ]);
  for (const bad of ["p50", "p99=1", "bytes.p50=1", "p50=-1", "p50=1,"]) {
    assert.throws(() => parseBudget(bad), bad);
  }
});

void test("checkBudget flags exceeded and unmeasured limits only", () => {
  const report = { firstByte: { p50: 33, p95: 51 }, burstEnd: null };
  assert.deepEqual(checkBudget(report, parseBudget("p50=33,p95=50,burstEnd.max=1")), [
    "firstByte.p95: 51 ms > 50 ms",
    "burstEnd.max: no samples",
  ]);
});

void test("an answer stands once its text is on screen and nothing it belongs to is still open", () => {
  const lines = ["", "count: 2"];
  assert.equal(answerStands("count: 2", lines, "x"), true);
  assert.equal(answerStands("count: 3", lines, "x"), false);
  assert.equal(answerStands("count: 2", lines, "\x1b[?2026hx"), false);
  assert.equal(answerStands("count: 2", lines, "\x1b[?2026hx\x1b[?2026l"), true);
});

void test("a picture stands once its last piece has arrived", () => {
  const picture = /_G[^;]*a=[Tp]/u;
  const first = "\x1b_Ga=T,i=4,m=1;AAAA\x1b\\";
  assert.equal(answerStands(picture, [], "count"), false);
  assert.equal(answerStands(picture, [], first), false);
  assert.equal(answerStands(picture, [], `${first}\x1b_Gm=0;AA`), false);
  assert.equal(answerStands(picture, [], `${first}\x1b_Gm=0;AA\x1b\\`), true);
});

void test("the probe responder answers DA1, size, DECRQM, CPR and Kitty queries in stream order", () => {
  const responder = createProbeResponder({
    cols: 10,
    rows: 4,
    cellPixelWidth: 9,
    cellPixelHeight: 19,
  });
  assert.equal(
    responder.feed(
      "\x1b[c\x1b[14t\x1b[16t\x1b[?2026$p\x1b[3;7H\x1b[6n\x1b_Gi=31,a=q,s=1;AAAA\x1b\\",
    ),
    "\x1b[?62;22c\x1b[4;76;90t\x1b[6;19;9t\x1b[?2026;2$y\x1b[3;7R\x1b_Gi=31;OK\x1b\\",
  );
  assert.equal(responder.feed("\x1b_Gi=9,a=p;\x1b\\"), "\x1b_Gi=9;ENOENT:Image not found\x1b\\");
  assert.equal(responder.feed("\x1b_Gi=5,a=q"), "");
  assert.equal(responder.feed(";x\x1b\\"), "\x1b_Gi=5;OK\x1b\\");
});

void test("sampleProcess reads this process and reports a gone pid as null", async () => {
  const { sampleProcess } = await import("./run.mjs");
  const sample = sampleProcess(process.pid);
  assert.ok(sample !== null && sample.rssMb > 1 && sample.cpuSeconds >= 0);
  assert.equal(sampleProcess(2 ** 22 + 1), null);
});

void test("parseCpuTime reads mm:ss.ss, h:mm:ss and dd-hh:mm:ss", async () => {
  const { parseCpuTime } = await import("./run.mjs");
  assert.equal(parseCpuTime("0:01.50"), 1.5);
  assert.equal(parseCpuTime("1:02:03"), 3723);
  assert.equal(parseCpuTime("1-00:00:10"), 86410);
  assert.throws(() => parseCpuTime("?"), /unrecognised/);
});

void test("frameEnd closes the ready frame at the first 50 ms gap", async () => {
  const { frameEnd } = await import("./run.mjs");
  const chunks = [{ ms: 300 }, { ms: 320 }, { ms: 340 }, { ms: 500 }];
  assert.equal(frameEnd(chunks, 1, 50), 340);
  assert.equal(frameEnd(chunks, -1, 50), null);
});

const frame = (trigger, total) =>
  JSON.stringify({ event: "sytui.profile.frame", trigger, total_ms: total });

void test("inputFrameTotals keeps measured key and pointer frames and skips other records", () => {
  const lines = [
    frame("state", 140),
    frame("key", 39.5),
    frame("pointer", 12),
    JSON.stringify({ event: "sytui.profile.slow", trigger: "key", frame_ms: 39.5 }),
    frame("key", null),
    "{not json",
    frame("key", 25),
    frame("pointer", null),
    frame("state", 18),
    frame("state", 90),
    "",
  ].join("\n");
  assert.deepEqual(inputFrameTotals(lines), [39.5, 12, 25, 18]);
  assert.deepEqual(parseBudget("frame.p95=16"), [{ metric: "frame", limit: "p95", max: 16 }]);
});
