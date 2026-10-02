#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const mode = process.argv[2];
const batchPath = process.argv[3];
const artifactPath = process.argv[4];
if (
  (mode !== "--cold" && mode !== "--warm") ||
  batchPath === undefined ||
  artifactPath === undefined
) {
  throw new Error(
    "usage: cross-language-benchmark-node.mjs --cold|--warm batches.tsv sytui-napi.node",
  );
}
const records = readFileSync(batchPath, "utf8")
  .trim()
  .split(/\r?\n/u)
  .map((line) => {
    const [stage, transaction, hex] = line.split("\t");
    if (stage === undefined || transaction === undefined || hex === undefined)
      throw new Error("invalid batch input");
    return { stage, transaction, hex, bytes: Buffer.from(hex, "hex") };
  });
const initial = one("initial");
const canonical = one("canonical");
const binding = createRequire(import.meta.url)(resolve(artifactPath));
if (typeof binding.create !== "function") throw new Error("Node-API artifact omitted create");
const native = binding.create({ headless: true });
const operations = [];

try {
  complete(initial);
  if (mode === "--cold") {
    const sample = measure(canonical);
    output([sample]);
  } else {
    complete(canonical);
    for (const item of records.filter(({ stage }) => stage === "warmup")) complete(item);
    const samples = [];
    for (const item of records.filter(({ stage }) => stage === "sample"))
      samples.push(measure(item));
    output(samples);
  }
} finally {
  native.dispose();
}

function one(stage) {
  const item = records.find((record) => record.stage === stage);
  if (item === undefined) throw new Error(`missing ${stage} batch`);
  return item;
}

function complete(item) {
  settle(item);
  operations.push(operation(item));
}

function measure(item) {
  const start = process.hrtime();
  const completed = settle(item);
  const elapsedNs = elapsedNanoseconds(start);
  operations.push(operation(item));
  return {
    transaction: item.transaction,
    elapsedNs,
    submitNs: completed.submitNs,
    waitNs: completed.waitNs,
    drainNs: completed.drainNs,
    eventDrainNs: completed.eventDrainNs,
    outputDrainNs: completed.outputDrainNs,
    wireBytes: item.bytes.byteLength,
    wireHex: item.bytes.toString("hex"),
    receipt: completed.receipt,
    event: completed.event,
    frame: completed.frame,
    output: completed.output,
    error: null,
  };
}

function settle(item) {
  const submitStart = process.hrtime();
  const receipt = native.commit(item.bytes);
  const submitNs = elapsedNanoseconds(submitStart);
  if (receipt.accepted !== true || receipt.transaction !== item.transaction)
    throw new Error("Node commit receipt mismatch");
  const waitStart = process.hrtime();
  const waitForCommit = native.waitForCommit ?? native.wait_for_commit;
  if (typeof waitForCommit !== "function" || waitForCommit.call(native, item.transaction) !== true)
    throw new Error("Node commit did not complete");
  const waitNs = elapsedNanoseconds(waitStart);
  const eventDrainStart = process.hrtime();
  const events = native.drainEvents(1);
  const eventDrainNs = elapsedNanoseconds(eventDrainStart);
  if (events.length !== 1 || events[0]?.transaction !== item.transaction)
    throw new Error("Node commit event mismatch");
  const event = events[0];
  const frame = appliedFrame(event, item.transaction);
  const outputDrainStart = process.hrtime();
  const drainOutput = native.drainOutputWithProvenance ?? native.drain_output_with_provenance;
  if (typeof drainOutput !== "function") throw new Error("Node output-chunk drain is unavailable");
  const chunks = [];
  let bytesHex = "";
  while (true) {
    const chunk = drainOutput.call(native, 0xffff_ffff);
    if (chunk === undefined || chunk === null) break;
    if (chunk.transaction !== item.transaction || chunk.frame !== frame.frame)
      throw new Error("Node commit output provenance mismatch");
    const chunkBytes = Buffer.from(chunk.bytes).toString("hex");
    chunks.push({
      transaction: chunk.transaction,
      offset: chunk.offset,
      total: chunk.total,
      frame: chunk.frame,
      rootEpoch: chunk.rootEpoch,
      bytesHex: chunkBytes,
    });
    bytesHex += chunkBytes;
  }
  const outputDrainNs = elapsedNanoseconds(outputDrainStart);
  const eventWitness = {
    kind: event.kind,
    transaction: event.transaction,
    nodeCount: event.nodeCount,
  };
  return {
    receipt: {
      accepted: receipt.accepted,
      transaction: receipt.transaction,
      queued: receipt.queued,
      woke: receipt.woke,
    },
    event: eventWitness,
    frame,
    output: {
      chunks,
      transaction: item.transaction,
      byteCount: bytesHex.length / 2,
      bytesHex,
    },
    submitNs,
    waitNs,
    eventDrainNs,
    outputDrainNs,
    drainNs: eventDrainNs + outputDrainNs,
  };
}

function appliedFrame(event, transaction) {
  const applied = event.applied;
  const nativeFrame = applied?.nativeFrame;
  if (
    applied === undefined ||
    applied.transaction !== transaction ||
    nativeFrame === undefined ||
    typeof nativeFrame.frameHash !== "string"
  ) {
    throw new Error("Node commit applied-frame witness is unavailable");
  }
  return {
    transaction: applied.transaction,
    sessionGeneration: applied.sessionGeneration,
    sceneRevision: applied.sceneRevision,
    rootEpoch: applied.rootEpoch,
    columns: applied.columns,
    rows: applied.rows,
    frame: applied.frame,
    nativeFrameHash: nativeFrame.frameHash,
    unicodeProfile: nativeFrame.unicodeProfile,
  };
}

function elapsedNanoseconds(start) {
  const [seconds, nanoseconds] = process.hrtime(start);
  return seconds * 1_000_000_000 + nanoseconds;
}

function output(samples) {
  process.stdout.write(
    JSON.stringify({
      schema: "sytui.language-overhead.worker",
      language: "node",
      version: process.version,
      artifactPath: resolve(artifactPath),
      operations,
      samples,
    }) + "\n",
  );
}

function operation(item) {
  return {
    stage: item.stage,
    transaction: item.transaction,
    wireBytes: item.bytes.byteLength,
    wireHex: item.bytes.toString("hex"),
  };
}
