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
  const receipt = native.commit(item.bytes);
  if (receipt.accepted !== true || receipt.transaction !== item.transaction)
    throw new Error("Node commit receipt mismatch");
  const waitForCommit = native.waitForCommit ?? native.wait_for_commit;
  if (typeof waitForCommit !== "function" || waitForCommit.call(native, item.transaction) !== true)
    throw new Error("Node commit did not complete");
  const events = native.drainEvents(1);
  if (events.length !== 1 || events[0]?.transaction !== item.transaction)
    throw new Error("Node commit event mismatch");
  operations.push(operation(item));
}

function measure(item) {
  const start = process.hrtime();
  const receipt = native.commit(item.bytes);
  const submitNs = elapsedNanoseconds(start);
  if (receipt.accepted !== true || receipt.transaction !== item.transaction)
    throw new Error("Node commit receipt mismatch");
  const waitStart = process.hrtime();
  const waitForCommit = native.waitForCommit ?? native.wait_for_commit;
  if (typeof waitForCommit !== "function" || waitForCommit.call(native, item.transaction) !== true)
    throw new Error("Node commit did not complete");
  const waitNs = elapsedNanoseconds(waitStart);
  const drainStart = process.hrtime();
  const events = native.drainEvents(1);
  const drainNs = elapsedNanoseconds(drainStart);
  const elapsedNs = elapsedNanoseconds(start);
  if (events.length !== 1 || events[0]?.transaction !== item.transaction)
    throw new Error("Node commit event mismatch");
  operations.push(operation(item));
  return {
    transaction: item.transaction,
    elapsedNs,
    submitNs,
    waitNs,
    drainNs,
    wireBytes: item.bytes.byteLength,
    wireHex: item.bytes.toString("hex"),
    error: null,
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
