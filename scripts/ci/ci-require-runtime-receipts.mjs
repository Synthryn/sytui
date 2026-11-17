// Requires every Node and Bun runtime partition to have left a passed, bounded stage receipt.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
const root = process.argv[2] ?? "dist/runtime-stage-receipts";
const partitions = {
  host: ["runtime-host", "runtime-slice"],
  showcase: ["runtime-showcase"],
  authority: ["runtime-authority"],
};
const fail = () => {
  throw new Error("Runtime partition proof is incomplete or invalid");
};
const exact = (actual, expected) =>
  JSON.stringify(actual.toSorted()) === JSON.stringify(expected.toSorted());
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const counter = (value) => value === "unavailable" || count(value);
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const events = new Set(["low", "high", "max", "oom", "oom_kill", "oom_group_kill"]);
function validMemory(value) {
  return (
    object(value) &&
    exact(Object.keys(value), ["currentBytes", "peakBytes", "events"]) &&
    counter(value.currentBytes) &&
    counter(value.peakBytes) &&
    (value.events === "unavailable" ||
      (object(value.events) &&
        Object.keys(value.events).length > 0 &&
        Object.entries(value.events).every(([key, total]) => events.has(key) && count(total))))
  );
}
function readRecords(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile() || stats.size > 8192) fail();
    const buffer = Buffer.alloc(8193);
    const bytes = readSync(fd, buffer, 0, buffer.length, 0);
    if (bytes !== stats.size) fail();
    return buffer
      .toString("utf8", 0, bytes)
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  } finally {
    closeSync(fd);
  }
}
if (process.env.RUNTIME_PARTITION_RESULT !== "success") fail();
const directories = ["node", "bun"].flatMap((runtime) =>
  Object.keys(partitions).map(
    (partition) => `sytui-stage-runtime-linux-x64-gnu-${runtime}-${partition}`,
  ),
);
if (!exact(readdirSync(root), directories)) fail();
let completedStages = 0;
for (const runtime of ["node", "bun"]) {
  for (const [partition, stages] of Object.entries(partitions)) {
    const directory = join(root, `sytui-stage-runtime-linux-x64-gnu-${runtime}-${partition}`);
    if (
      !lstatSync(directory).isDirectory() ||
      !exact(
        readdirSync(directory),
        stages.map((stage) => `${stage}.jsonl`),
      )
    )
      fail();
    for (const stage of stages) {
      const records = readRecords(join(directory, `${stage}.jsonl`));
      if (records.length !== 2) fail();
      const [start, end] = records;
      const fields = ["stage", "event", "elapsedMilliseconds", "memory"];
      if (
        !object(start) ||
        !object(end) ||
        !exact(Object.keys(start), fields) ||
        !exact(Object.keys(end), [...fields, "outcome", "status", "signal", "error"]) ||
        start.stage !== stage ||
        end.stage !== stage ||
        start.event !== "start" ||
        end.event !== "end" ||
        !count(start.elapsedMilliseconds) ||
        !count(end.elapsedMilliseconds) ||
        end.elapsedMilliseconds < start.elapsedMilliseconds ||
        !validMemory(start.memory) ||
        !validMemory(end.memory) ||
        end.outcome !== "passed" ||
        end.status !== 0 ||
        end.signal !== null ||
        end.error !== null
      )
        fail();
      completedStages += 1;
    }
  }
}
console.log(JSON.stringify({ completedStages, partitions: directories.length }));
