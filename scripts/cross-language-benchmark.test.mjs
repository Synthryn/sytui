import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildBatches,
  assertCleanSourceRevision,
  assertGeneratedJavaScriptPackagesResolved,
  assertGeneratedJavaScriptUnchanged,
  assertNodeRustParity,
  expectedOperations,
  hashGeneratedJavaScript,
  isolatedGoEnvironment,
  observedLoadedArtifact,
  percentile,
  summarizeSamples,
  validateWorkerOutput,
} from "./cross-language-benchmark.mjs";

const corpus = JSON.parse(
  readFileSync(new URL("../spec/sytui/cross-language-corpus.json", import.meta.url), "utf8"),
);

function paritySample({ transaction, hex, expectedOutputHex }, index) {
  return {
    transaction,
    wireBytes: hex.length / 2,
    wireHex: hex,
    elapsedNs: 10,
    submitNs: 2,
    waitNs: 3,
    drainNs: 5,
    error: null,
    receipt: { accepted: true, transaction, queued: 1, woke: true },
    event: { kind: "commit", transaction, nodeCount: 2 },
    frame: {
      transaction,
      sessionGeneration: "1",
      sceneRevision: "0",
      rootEpoch: "0",
      columns: 80,
      rows: 24,
      frame: `frame-${index}`,
      nativeFrameHash: "456",
      unicodeProfile: "sytui-unicode-17-narrow-v1",
    },
    output: {
      chunks: [
        {
          transaction,
          offset: 0,
          total: 7,
          frame: `frame-${index}`,
          rootEpoch: "0",
          bytesHex: expectedOutputHex,
        },
      ],
      transaction,
      byteCount: 7,
      bytesHex: expectedOutputHex,
    },
  };
}

void test("two-node mount/update corpus batches are deterministic", async () => {
  const first = await buildBatches(corpus, 10);
  assert.deepEqual(await buildBatches(corpus, 10), first);
  assert.equal(first.length, 17);
  assert.deepEqual(
    first.slice(0, 2).map(({ stage }) => stage),
    ["initial", "canonical"],
  );
  assert.deepEqual(
    first.map(({ transaction }) => transaction),
    Array.from({ length: 17 }, (_, index) => String(index + 1)),
  );
  assert.ok(first.slice(1).every(({ hex }) => hex.length === 110));
  assert.notEqual(first[0]?.hex, first[1]?.hex);
});

void test("benchmark percentiles use nearest-rank p50/p95", () => {
  assert.equal(percentile([30, 10, 20], 0.5), 20);
  assert.equal(percentile([30, 10, 20], 0.95), 30);
  assert.throws(() => percentile([], 0.5), /needs samples/u);
});

void test("summary reports commit latency, wire size, throughput, and failures", () => {
  const result = summarizeSamples([
    { elapsedNs: 10, wireBytes: 8, error: null },
    { elapsedNs: 20, wireBytes: 9, error: "rejected" },
    { elapsedNs: 30, wireBytes: 10, error: null },
  ]);
  assert.deepEqual(result, {
    p50Ns: 20,
    p95Ns: 30,
    wireBytesP50: 9,
    wireBytesP95: 10,
    updatesPerSecond: 50_000_000,
    sampleCount: 3,
    errorCount: 1,
  });
});

void test("worker evidence must match every decoded batch and measured update", () => {
  const batches = [
    { stage: "initial", transaction: "1", hex: "0102" },
    { stage: "canonical", transaction: "2", hex: "0304" },
  ];
  const value = {
    schema: "sytui.language-overhead.worker",
    language: "rust",
    operations: expectedOperations(batches),
    samples: [
      {
        transaction: "2",
        wireBytes: 2,
        wireHex: "0304",
        elapsedNs: 5,
        submitNs: 2,
        waitNs: 0,
        drainNs: 1,
        error: null,
      },
    ],
  };
  assert.doesNotThrow(() =>
    validateWorkerOutput(value, "rust", expectedOperations(batches), [batches[1]]),
  );
  assert.throws(
    () =>
      validateWorkerOutput(
        { ...value, operations: value.operations.slice(1) },
        "rust",
        expectedOperations(batches),
        [batches[1]],
      ),
    /exact canonical batches/u,
  );
  assert.throws(
    () =>
      validateWorkerOutput(
        { ...value, samples: [{ ...value.samples[0], wireHex: "0506" }] },
        "rust",
        expectedOperations(batches),
        [batches[1]],
      ),
    /expected batch/u,
  );
});

void test("Node-to-Rust ratio requires exact receipt, event, frame, and output parity for 40 samples", async () => {
  const expectedSamples = (await buildBatches(corpus, 40)).filter(
    ({ stage }) => stage === "sample",
  );
  const node = expectedSamples.map(paritySample);
  const rust = structuredClone(node);

  assert.deepEqual(assertNodeRustParity(node, rust, expectedSamples), {
    status: "exact",
    sampleCount: 40,
  });
  for (const [name, mutate] of [
    [
      "output",
      (value) => {
        value.samples[0].output.bytesHex = "0304";
      },
    ],
    [
      "output",
      (value) => {
        value.samples[0].output.chunks[0].total = 3;
      },
    ],
    [
      "receipt",
      (value) => {
        value.samples[0].receipt.woke = false;
      },
    ],
    [
      "event",
      (value) => {
        value.samples[0].event.nodeCount = 1;
      },
    ],
    [
      "frame",
      (value) => {
        value.samples[0].frame.nativeFrameHash = "789";
      },
    ],
  ]) {
    const mismatched = structuredClone(rust);
    mutate({ samples: mismatched });
    assert.throws(
      () => assertNodeRustParity(node, mismatched, expectedSamples),
      new RegExp(name, "u"),
    );
  }
  const emptyNode = structuredClone(node);
  const emptyRust = structuredClone(rust);
  for (const samples of [emptyNode, emptyRust]) {
    samples[0].output = {
      chunks: [],
      transaction: samples[0].transaction,
      byteCount: 0,
      bytesHex: "",
    };
  }
  assert.throws(
    () => assertNodeRustParity(emptyNode, emptyRust, expectedSamples),
    /canonical seven-byte output/u,
  );
  assert.throws(
    () => assertNodeRustParity(node.slice(1), rust.slice(1), expectedSamples),
    /40 warm samples/u,
  );
});

void test("source revision evidence rejects dirty or changed source trees", () => {
  const revision = "a".repeat(40);
  assert.equal(assertCleanSourceRevision(revision, revision, ""), revision);
  assert.throws(
    () => assertCleanSourceRevision(revision, revision, " M scripts/cross-language-benchmark.mjs"),
    /source tree is dirty/u,
  );
  assert.throws(
    () => assertCleanSourceRevision(revision, "b".repeat(40), ""),
    /source revision changed/u,
  );
});

void test("generated JavaScript hash is stable and rejects changed ignored distribution output", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-benchmark-js-inputs-"));
  const directories = [
    "packages/sytui-jsx/dist",
    "packages/sytui-core/dist",
    "packages/sytui-spec/dist",
  ];
  assert.doesNotThrow(() => assertGeneratedJavaScriptPackagesResolved());
  try {
    for (const [index, directory] of directories.entries()) {
      const path = join(root, directory);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, "index.js"), `export const packageIndex = ${index};\n`);
    }
    const loadedHash = hashGeneratedJavaScript(root);
    assert.equal(hashGeneratedJavaScript(root), loadedHash);
    assert.doesNotThrow(() =>
      assertGeneratedJavaScriptUnchanged(loadedHash, hashGeneratedJavaScript(root)),
    );

    writeFileSync(join(root, directories[0], "index.js"), "export const stale = true;\n");
    const changedHash = hashGeneratedJavaScript(root);
    assert.notEqual(changedHash, loadedHash);
    assert.throws(
      () => assertGeneratedJavaScriptUnchanged(loadedHash, changedHash),
      /generated JavaScript changed/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Go C ABI load proof isolates loader variables and requires the exact observed artifact", () => {
  const artifact = "/tmp/sytui-language-overhead/cabi/libsytui_cabi.so";
  const environment = isolatedGoEnvironment(
    {
      PATH: "/usr/bin",
      LD_LIBRARY_PATH: "/untrusted/lib",
      LD_PRELOAD: "/untrusted/preload.so",
      LD_DEBUG: "all",
      DYLD_LIBRARY_PATH: "/untrusted/dyld",
      DYLD_INSERT_LIBRARIES: "/untrusted/insert.dylib",
    },
    artifact,
    "linux",
  );
  assert.equal(environment.PATH, "/usr/bin");
  assert.equal(environment.SYTUI_CABI_ARTIFACT, artifact);
  assert.equal(environment.LD_LIBRARY_PATH, "/tmp/sytui-language-overhead/cabi");
  assert.equal(environment.LD_PRELOAD, undefined);
  assert.equal(environment.LD_DEBUG, undefined);
  assert.equal(environment.DYLD_LIBRARY_PATH, undefined);
  assert.equal(environment.DYLD_INSERT_LIBRARIES, undefined);
  const darwinEnvironment = isolatedGoEnvironment(
    { DYLD_LIBRARY_PATH: "/untrusted/dyld", DYLD_INSERT_LIBRARIES: "/untrusted/insert.dylib" },
    "/private/tmp/sytui-language-overhead/cabi/libsytui_cabi.dylib",
    "darwin",
  );
  assert.equal(darwinEnvironment.DYLD_LIBRARY_PATH, "/private/tmp/sytui-language-overhead/cabi");
  assert.equal(darwinEnvironment.DYLD_INSERT_LIBRARIES, "");
  assert.equal(darwinEnvironment.LD_LIBRARY_PATH, undefined);
  assert.equal(
    observedLoadedArtifact(` 123: calling init: ${artifact}\n`, artifact, "linux"),
    artifact,
  );
  assert.equal(
    observedLoadedArtifact(" 123: calling init: /untrusted/libsytui_cabi.so\n", artifact, "linux"),
    undefined,
  );
  const darwinArtifact = "/private/tmp/sytui-language-overhead/cabi/libsytui_cabi.dylib";
  assert.equal(
    observedLoadedArtifact(`dyld[123]: loaded: ${darwinArtifact}\n`, darwinArtifact, "darwin"),
    `dyld[123]: loaded: ${darwinArtifact}`,
  );
});
