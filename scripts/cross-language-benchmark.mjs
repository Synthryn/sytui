#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CORPUS_PATH = join(ROOT, "spec", "sytui", "cross-language-corpus.json");
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_ITERATIONS = 40;
const COLD_TIMEOUT_MS = 60_000;
const WARM_TIMEOUT_MS = 120_000;
const BUILD_TIMEOUT_MS = 600_000;
const GENERATED_JS_ENTRIES = [
  ["@sytui/jsx", "packages/sytui-jsx/dist/index.js"],
  ["@sytui/core", "packages/sytui-core/dist/index.js"],
  ["@sytui/spec", "packages/sytui-spec/dist/index.js"],
];
const GENERATED_JS_DIRECTORIES = [
  "packages/sytui-jsx/dist",
  "packages/sytui-core/dist",
  "packages/sytui-spec/dist",
];

if (process.argv[1] !== undefined && resolve(process.argv[1]) === SCRIPT_PATH) {
  void main().catch((error) => {
    process.stderr.write(
      `language benchmark failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}

export function percentile(values, fraction) {
  if (values.length === 0 || fraction <= 0 || fraction > 1) {
    throw new Error("percentile needs samples and a fraction in (0, 1]");
  }
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * fraction) - 1];
}

export function summarizeSamples(samples) {
  if (samples.length === 0) throw new Error("benchmark has no samples");
  const latencies = samples.map(({ elapsedNs }) => elapsedNs);
  const wireBytes = samples.map(({ wireBytes: bytes }) => bytes);
  const elapsed = latencies.reduce((total, value) => total + value, 0);
  return {
    p50Ns: percentile(latencies, 0.5),
    p95Ns: percentile(latencies, 0.95),
    wireBytesP50: percentile(wireBytes, 0.5),
    wireBytesP95: percentile(wireBytes, 0.95),
    updatesPerSecond: elapsed === 0 ? 0 : (samples.length * 1_000_000_000) / elapsed,
    sampleCount: samples.length,
    errorCount: samples.filter(({ error }) => error !== null).length,
  };
}

async function main() {
  const iterations = parseIterations(process.argv[2]);
  if (!process.version.startsWith("v22."))
    throw new Error("run with the repository Node 22 toolchain");
  const sourceRevision = readCleanSourceRevision();
  const generatedJavaScriptHash = prepareGeneratedJavaScript(sourceRevision);
  const temporaryRoot = process.platform === "darwin" ? "/private/tmp" : tmpdir();
  if (!existsSync(temporaryRoot)) throw new Error("benchmark temporary directory is unavailable");
  const corpus = JSON.parse(readFileSync(CORPUS_PATH, "utf8"));
  const runDirectory = mkdtempSync(join(temporaryRoot, "sytui-language-overhead-"));
  const batches = await buildBatches(corpus, iterations);
  const batchPath = join(runDirectory, "batches.tsv");
  writeFileSync(
    batchPath,
    batches.map(({ stage, transaction, hex }) => `${stage}\t${transaction}\t${hex}`).join("\n") +
      "\n",
  );
  const cargo = findExecutable(["cargo"]);
  if (cargo === null) throw new Error("Cargo is unavailable");
  const cargoTarget = join(runDirectory, "cargo-target");
  const cargoEnvironment = { CARGO_NET_OFFLINE: "true", CARGO_TARGET_DIR: cargoTarget };
  const python = findPython();
  const go = findExecutable(["go"], ["version"]);
  if (go === null) throw new Error("Go toolchain is unavailable");
  const rustVersion = commandOutput("rustc", ["--version"], ROOT);
  if (!/^rustc 1\.85(?:\.|$)/u.test(rustVersion))
    throw new Error(`expected Rust 1.85; found ${rustVersion}`);

  const nodeBuild = buildNode(cargo, cargoTarget, runDirectory, cargoEnvironment);
  const pythonBuild = buildPython(python, cargoTarget, runDirectory, cargoEnvironment);
  const cabiBuild = buildCabi(cargo, cargoTarget, runDirectory, cargoEnvironment);
  const goBinary = join(runDirectory, "go-benchmark");
  const goBuild = buildGo(go, goBinary, runDirectory, cabiBuild.artifact);
  const rust = buildRust(cargo, cargoTarget, runDirectory, cargoEnvironment);

  const coldOperations = expectedOperations(
    batches.filter(({ stage }) => stage === "initial" || stage === "canonical"),
  );
  const warmOperations = expectedOperations(batches);
  const coldSamples = batches.filter(({ stage }) => stage === "canonical");
  const warmSamples = batches.filter(({ stage }) => stage === "sample");
  const nodeWorker = join(ROOT, "scripts/cross-language-benchmark-node.mjs");
  const pythonWorker = join(ROOT, "scripts/cross-language-benchmark-python.py");
  const nodeCold = runWorker(
    "node",
    process.execPath,
    [nodeWorker, "--cold", batchPath, nodeBuild.artifact],
    ROOT,
    runDirectory,
    1,
    coldOperations,
    coldSamples,
  );
  const nodeWarm = runWorker(
    "node",
    process.execPath,
    [nodeWorker, "--warm", batchPath, nodeBuild.artifact],
    ROOT,
    runDirectory,
    iterations,
    warmOperations,
    warmSamples,
  );
  const pythonEnvironment = { PYTHONPATH: "", PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1" };
  const pythonCold = runWorker(
    "python",
    pythonBuild.executable,
    [pythonWorker, "--cold", batchPath],
    ROOT,
    runDirectory,
    1,
    coldOperations,
    coldSamples,
    pythonEnvironment,
  );
  const pythonWarm = runWorker(
    "python",
    pythonBuild.executable,
    [pythonWorker, "--warm", batchPath],
    ROOT,
    runDirectory,
    iterations,
    warmOperations,
    warmSamples,
    pythonEnvironment,
  );
  const { cold: goCold, warm: goWarm } = runGoWorkers({
    binary: goBinary,
    batchPath,
    directory: runDirectory,
    iterations,
    cabi: cabiBuild,
    coldOperations,
    coldSamples,
    warmOperations,
    warmSamples,
  });
  const rustCold = runRustWorker(
    rust.artifact,
    rust.sha256,
    "--cold",
    batchPath,
    runDirectory,
    1,
    coldOperations,
    coldSamples,
  );
  const rustWarm = runRustWorker(
    rust.artifact,
    rust.sha256,
    "--warm",
    batchPath,
    runDirectory,
    iterations,
    warmOperations,
    warmSamples,
  );
  assertWorkerArtifact(nodeCold, nodeBuild.artifact, "Node-API");
  assertWorkerArtifact(nodeWarm, nodeBuild.artifact, "Node-API");
  assertWorkerArtifact(pythonCold, pythonBuild.extension, "Python wheel", "nativePath");
  assertWorkerArtifact(pythonWarm, pythonBuild.extension, "Python wheel", "nativePath");
  assertBenchmarkInputsUnchanged(sourceRevision, generatedJavaScriptHash);
  const nodeRustParity = assertNodeRustParity(
    nodeWarm.value.samples,
    rustWarm.value.samples,
    warmSamples,
  );

  const results = {
    rust: workerResult(rustCold, rustWarm, rust.version, rust.artifact, rust.buildMs),
    node: workerResult(
      nodeCold,
      nodeWarm,
      nodeBuild.version,
      nodeBuild.artifact,
      nodeBuild.buildMs,
    ),
    python: workerResult(
      pythonCold,
      pythonWarm,
      pythonBuild.version,
      pythonBuild.wheel,
      pythonBuild.buildMs,
    ),
    go: workerResult(goCold, goWarm, goBuild.version, goBinary, goBuild.buildMs),
  };
  if (iterations === DEFAULT_ITERATIONS) {
    results.node.warm.ratioToRust = {
      p50: results.node.warm.p50Ns / results.rust.warm.p50Ns,
      p95: results.node.warm.p95Ns / results.rust.warm.p95Ns,
    };
  }
  const report = {
    schema: "sytui.language-overhead.benchmark",
    sourceRevision,
    generatedJavaScript: { status: "unchanged", sha256: generatedJavaScriptHash },
    corpus: { authority: corpus.authority, sha256: hashFile(CORPUS_PATH) },
    toolchains: {
      node: process.version,
      rust: rustVersion,
      python: pythonBuild.version,
      go: goBuild.version,
    },
    artifacts: {
      rust: results.rust.artifact,
      node: { path: nodeBuild.artifact, sha256: hashFile(nodeBuild.artifact) },
      pythonWheel: { path: pythonBuild.wheel, sha256: hashFile(pythonBuild.wheel) },
      pythonExtension: { path: pythonBuild.extension, sha256: hashFile(pythonBuild.extension) },
      go: results.go.artifact,
      goCAbi: { path: cabiBuild.artifact, sha256: cabiBuild.sha256 },
    },
    batchParity: {
      status: "exact",
      sha256: hashFile(batchPath),
      coldOperationCount: coldOperations.length,
      warmOperationCount: warmOperations.length,
      sampleCount: warmSamples.length,
    },
    profiles: {
      rust: "Cargo release; direct NativeSession headless API",
      node: "Cargo release",
      python: "Cargo release wheel",
      go: "Go default optimized build",
      goCAbi: "Cargo release; isolated per-run link and load path",
    },
    iterations,
    rawResultsPath: runDirectory,
    fixture: { mount: "scene-mount", update: "mutation-update", nodeCount: 2 },
    dense: {
      status: "notMeasured",
      reason:
        "A distinct larger workload is not included; these results do not imply feed-scale performance.",
    },
    boundary: {
      timed:
        "Node-to-Rust ratio: NativeSession commit, exact completion wait, event drain, and output-chunk drain; Node includes JavaScript/N-API dispatch. Python and Go timings are reported without a Rust ratio.",
      batches:
        "Node reconciles the two corpus fixtures once before timing; every worker verifies the exact decoded mount, update, and warmup bytes and transactions",
      reconciliation:
        "host tree reconciliation and text serialization are excluded for every binding; Node-only reconciliation is not timed",
      wireDecode: "binding conversion and Rust protocol decode remain timed",
      coldProcess:
        "reported separately; includes startup, runtime/session creation, scene mount, canonical mutation update, and teardown, not import-only time",
      ratio:
        "Node/Rust p50/p95 only after exact receipt, event, frame, output-byte, and output-chunk parity across all warm samples; emitted only for the canonical 40-sample run. Cold is one separate observation with no ratio.",
    },
    nodeRustParity,
    nodeRustRatio:
      iterations === DEFAULT_ITERATIONS
        ? { status: "emitted", sampleCount: iterations }
        : {
            status: "notEmitted",
            reason: `Node-to-Rust ratio requires exactly ${DEFAULT_ITERATIONS} warm samples`,
          },
    results,
  };
  writeFileSync(join(runDirectory, "summary.json"), JSON.stringify(report, null, 2) + "\n");
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}

export async function buildBatches(corpus, iterations) {
  const { createElement, IncrementalComponentReconciler } = await import("@sytui/jsx");
  const initial = corpus.fixtures.find(({ fixtureId }) => fixtureId === "scene-mount");
  const update = corpus.fixtures.find(({ fixtureId }) => fixtureId === "mutation-update");
  if (initial === undefined || update === undefined || update.stimulus.nextText !== "updated") {
    throw new Error("canonical scene-mount/mutation-update fixtures are missing or changed");
  }
  const defaults = corpus.stimulusDefaults;
  const stimulus = { ...defaults, ...initial.stimulus };
  const updateStimulus = { ...defaults, ...update.stimulus };
  if (stimulus.scene.children.length !== 1 || updateStimulus.scene.children.length !== 1) {
    throw new Error("scene-mount/mutation-update must retain the canonical two-node scene");
  }
  const reconciler = new IncrementalComponentReconciler({ styleRuntime: "rust", session: 1n });
  const stages = [];
  const append = (stage, tree, expectedText) => {
    const result = reconciler.reconcile(tree);
    if (stage !== "initial" && result.encoded.byteLength !== 55)
      throw new Error("canonical benchmark commits must remain 55 bytes");
    const transaction = result.batch.operations.at(-1)?.transaction;
    if (typeof transaction !== "bigint")
      throw new Error("canonical batch omitted its commit transaction");
    stages.push({
      stage,
      transaction: transaction.toString(),
      hex: Buffer.from(result.encoded).toString("hex"),
      expectedOutputHex: Buffer.from(expectedText, "utf8").toString("hex"),
    });
  };
  const buildScene = (value, text) => scene(value, text, createElement);
  append("initial", buildScene(stimulus, defaults.text), defaults.text);
  append(
    "canonical",
    buildScene(updateStimulus, update.stimulus.nextText),
    update.stimulus.nextText,
  );
  for (let index = 0; index < 5; index += 1) {
    const text = index % 2 === 0 ? "stale!!" : "updated";
    append("warmup", buildScene(defaults, text), text);
  }
  for (let index = 0; index < iterations; index += 1) {
    const text = index % 2 === 0 ? "updated" : "stale!!";
    append("sample", buildScene(defaults, text), text);
  }
  return stages;
}

export function expectedOperations(batches) {
  return batches.map(({ stage, transaction, hex }) => ({
    stage,
    transaction,
    wireBytes: hex.length / 2,
    wireHex: hex,
  }));
}

export function validateWorkerOutput(value, language, expectedOperationsList, expectedSamples) {
  if (typeof value !== "object" || value === null)
    throw new Error(`${language} returned invalid benchmark output`);
  if (value.schema !== "sytui.language-overhead.worker" || value.language !== language) {
    throw new Error(`${language} returned invalid benchmark output`);
  }
  if (JSON.stringify(value.operations) !== JSON.stringify(expectedOperationsList)) {
    throw new Error(`${language} did not process the exact canonical batches`);
  }
  if (!Array.isArray(value.samples) || value.samples.length !== expectedSamples.length) {
    throw new Error(
      `${language} returned ${value.samples?.length ?? 0} samples; expected ${expectedSamples.length}`,
    );
  }
  for (const [index, sample] of value.samples.entries()) {
    const expected = expectedSamples[index];
    if (
      sample.transaction !== expected.transaction ||
      sample.wireHex !== expected.hex ||
      sample.wireBytes !== expected.hex.length / 2 ||
      sample.error !== null ||
      !Number.isSafeInteger(sample.elapsedNs) ||
      sample.elapsedNs <= 0 ||
      [sample.submitNs, sample.waitNs, sample.drainNs].some(
        (duration) => !Number.isSafeInteger(duration) || duration < 0,
      )
    ) {
      throw new Error(`${language} sample ${index} did not commit the expected batch`);
    }
  }
}

export function assertNodeRustParity(nodeSamples, rustSamples, expectedSamples) {
  if (!Array.isArray(expectedSamples))
    throw new Error("Node-to-Rust ratio has no canonical expected samples");
  const expectedCount = expectedSamples.length;
  if (
    !Array.isArray(nodeSamples) ||
    !Array.isArray(rustSamples) ||
    nodeSamples.length !== expectedCount ||
    rustSamples.length !== expectedCount
  ) {
    throw new Error(`Node-to-Rust ratio requires exactly ${expectedCount} warm samples per path`);
  }
  for (const [index, node] of nodeSamples.entries()) {
    const rust = rustSamples[index];
    const expected = expectedSamples[index];
    if (rust === undefined) throw new Error(`Rust sample ${index} is missing`);
    if (expected === undefined || expected.stage !== "sample")
      throw new Error(`Node/Rust sample ${index} has no canonical expected batch`);
    if (
      node.transaction !== expected.transaction ||
      node.wireBytes !== expected.hex.length / 2 ||
      node.wireHex !== expected.hex
    ) {
      throw new Error(`Node/Rust sample ${index} does not match its canonical batch`);
    }
    for (const [language, sample] of [
      ["Node", node],
      ["Rust", rust],
    ])
      validateCommitSampleWitness(sample, language, index, expected.expectedOutputHex);
    for (const field of [
      "transaction",
      "wireBytes",
      "wireHex",
      "receipt",
      "event",
      "frame",
      "output",
    ]) {
      if (!isDeepStrictEqual(node[field], rust[field])) {
        throw new Error(`Node/Rust sample ${index} ${field} mismatch`);
      }
    }
  }
  return { status: "exact", sampleCount: expectedCount };
}

export function assertCleanSourceRevision(expectedRevision, currentRevision, status) {
  if (!/^[0-9a-f]{40}$/u.test(expectedRevision) || expectedRevision !== currentRevision)
    throw new Error("source revision changed during benchmark");
  if (status !== "") throw new Error("benchmark source tree is dirty");
  return expectedRevision;
}

export function hashGeneratedJavaScript(sourceRoot = ROOT) {
  const files = GENERATED_JS_DIRECTORIES.flatMap((directory) =>
    collectJavaScriptFiles(join(sourceRoot, directory)),
  ).toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  if (files.length === 0) throw new Error("generated JavaScript inputs are missing");
  const hash = createHash("sha256");
  for (const file of files) {
    hash
      .update(relative(sourceRoot, file).split(sep).join("/"))
      .update("\0")
      .update(readFileSync(file))
      .update("\0");
  }
  return hash.digest("hex");
}

export function assertGeneratedJavaScriptPackagesResolved() {
  for (const [name, entry] of GENERATED_JS_ENTRIES) {
    const resolvedEntry = realpathSync(fileURLToPath(import.meta.resolve(name)));
    if (resolvedEntry !== realpathSync(join(ROOT, entry)))
      throw new Error(`${name} did not resolve to its generated source package`);
  }
}

export function assertGeneratedJavaScriptUnchanged(expectedHash, currentHash) {
  if (expectedHash !== currentHash)
    throw new Error("generated JavaScript changed during benchmark");
}

function collectJavaScriptFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return collectJavaScriptFiles(path);
    return entry.isFile() && entry.name.endsWith(".js") ? [path] : [];
  });
}

function prepareGeneratedJavaScript(sourceRevision) {
  runChecked(
    "npm",
    ["run", "build:typescript"],
    ROOT,
    {},
    BUILD_TIMEOUT_MS,
    "TypeScript package build",
  );
  readCleanSourceRevision(sourceRevision);
  assertGeneratedJavaScriptPackagesResolved();
  return hashGeneratedJavaScript();
}

function assertBenchmarkInputsUnchanged(sourceRevision, generatedJavaScriptHash) {
  readCleanSourceRevision(sourceRevision);
  assertGeneratedJavaScriptPackagesResolved();
  assertGeneratedJavaScriptUnchanged(generatedJavaScriptHash, hashGeneratedJavaScript());
}

function readCleanSourceRevision(expectedRevision) {
  const currentRevision = commandOutput("git", ["rev-parse", "HEAD"], ROOT);
  return assertCleanSourceRevision(
    expectedRevision ?? currentRevision,
    currentRevision,
    commandOutput("git", ["status", "--porcelain", "--untracked-files=all"], ROOT),
  );
}

function validateCommitSampleWitness(sample, language, index, expectedOutputHex) {
  const label = `${language} sample ${index}`;
  if (typeof sample !== "object" || sample === null || typeof sample.transaction !== "string")
    throw new Error(`${label} omitted its completed-commit witness`);
  const transaction = sample.transaction;
  const { receipt, event, frame, output } = sample;
  if (
    typeof receipt !== "object" ||
    receipt === null ||
    receipt.accepted !== true ||
    receipt.transaction !== transaction ||
    !Number.isInteger(receipt.queued) ||
    typeof receipt.woke !== "boolean"
  ) {
    throw new Error(`${label} receipt is invalid`);
  }
  if (
    typeof event !== "object" ||
    event === null ||
    event.kind !== "commit" ||
    event.transaction !== transaction ||
    !Number.isInteger(event.nodeCount)
  ) {
    throw new Error(`${label} event is invalid`);
  }
  if (
    typeof frame !== "object" ||
    frame === null ||
    frame.transaction !== transaction ||
    typeof frame.sessionGeneration !== "string" ||
    typeof frame.sceneRevision !== "string" ||
    typeof frame.rootEpoch !== "string" ||
    !Number.isInteger(frame.columns) ||
    !Number.isInteger(frame.rows) ||
    typeof frame.frame !== "string" ||
    typeof frame.nativeFrameHash !== "string" ||
    typeof frame.unicodeProfile !== "string"
  ) {
    throw new Error(`${label} applied-frame witness is invalid`);
  }
  if (
    typeof output !== "object" ||
    output === null ||
    output.transaction !== transaction ||
    !/^(?:[\da-f]{2}){7}$/u.test(expectedOutputHex) ||
    !Array.isArray(output.chunks) ||
    output.chunks.length !== 1 ||
    output.byteCount !== 7 ||
    output.bytesHex !== expectedOutputHex
  ) {
    throw new Error(`${label} output did not match canonical seven-byte output`);
  }
  let bytesHex = "";
  for (const chunk of output.chunks) {
    if (
      typeof chunk !== "object" ||
      chunk === null ||
      chunk.transaction !== transaction ||
      chunk.offset !== 0 ||
      chunk.total !== 7 ||
      typeof chunk.frame !== "string" ||
      typeof chunk.rootEpoch !== "string" ||
      chunk.frame !== frame.frame ||
      chunk.rootEpoch !== frame.rootEpoch ||
      chunk.bytesHex !== expectedOutputHex
    ) {
      throw new Error(`${label} output chunk did not match canonical seven-byte output`);
    }
    bytesHex += chunk.bytesHex;
  }
  if (bytesHex !== output.bytesHex)
    throw new Error(`${label} output chunks do not match output bytes`);
}

function scene(stimulus, textValue, createElement) {
  const child = stimulus.scene.children[0];
  return createElement(
    "view",
    { id: "1", className: stimulus.scene.className },
    [
      createElement(
        "text",
        {
          id: "2",
          className: child.className,
          text: textValue,
          semantics: { role: child.semanticRole, name: textValue, value: textValue },
        },
        undefined,
        child.key,
      ),
    ],
    stimulus.scene.key,
  );
}

function runWorker(
  language,
  command,
  args,
  cwd,
  directory,
  iterations,
  operations,
  expectedSamples,
  extraEnvironment = {},
) {
  const environment =
    language === "go"
      ? isolatedGoEnvironment(
          { ...process.env, ...extraEnvironment },
          extraEnvironment.SYTUI_CABI_ARTIFACT,
        )
      : { ...process.env, ...extraEnvironment };
  const run = timed(
    command,
    args,
    cwd,
    environment,
    iterations === 1 ? COLD_TIMEOUT_MS : WARM_TIMEOUT_MS,
  );
  if (run.status !== 0)
    throw new Error(
      `${language} benchmark failed (${run.status}): ${run.stderr.trim().slice(0, 400)}`,
    );
  const value = JSON.parse(run.stdout);
  validateWorkerOutput(value, language, operations, expectedSamples);
  if (
    language === "python" &&
    (typeof value.modulePath !== "string" || !value.modulePath.includes("site-packages"))
  ) {
    throw new Error("Python binding did not load from the fresh wheel site-packages path");
  }
  writeFileSync(
    join(directory, `${language}-${iterations === 1 ? "cold" : "warm"}.raw.json`),
    run.stdout,
  );
  return { value, wallMs: run.wallMs };
}

function runRustWorker(
  binary,
  artifactSha256,
  mode,
  batchPath,
  directory,
  iterations,
  operations,
  expectedSamples,
) {
  assertFileSha256(binary, artifactSha256, "Rust NativeSession worker");
  const run = timed(
    binary,
    [mode, batchPath],
    ROOT,
    process.env,
    iterations === 1 ? COLD_TIMEOUT_MS : WARM_TIMEOUT_MS,
  );
  assertFileSha256(binary, artifactSha256, "Rust NativeSession worker");
  if (run.status !== 0)
    throw new Error(`Rust benchmark failed (${run.status}): ${run.stderr.trim().slice(0, 400)}`);
  const value = JSON.parse(run.stdout);
  writeFileSync(join(directory, `rust-${mode.slice(2)}.raw.json`), run.stdout);
  validateWorkerOutput(value, "rust", operations, expectedSamples);
  return { value, wallMs: run.wallMs };
}

function buildNode(cargo, cargoTarget, directory, environment) {
  const started = process.hrtime();
  buildCargo(
    cargo,
    ["build", "--offline", "--locked", "--release", "-p", "sytui-napi"],
    ROOT,
    environment,
  );
  const nativeName = process.platform === "darwin" ? "libsytui_napi.dylib" : "libsytui_napi.so";
  const source = join(cargoTarget, "release", nativeName);
  const artifact = join(directory, "sytui-napi.node");
  copyFileSync(source, artifact);
  return { artifact, version: process.version, buildMs: elapsedMs(started) };
}

function buildPython(python, cargoTarget, directory, environment) {
  const started = process.hrtime();
  const wheelDirectory = join(directory, "python-wheels");
  const virtualEnvironment = join(directory, "python-env");
  mkdirSync(wheelDirectory, { recursive: true });
  buildMaturin(
    python,
    [
      "build",
      "--offline",
      "--locked",
      "--release",
      "--manifest-path",
      join(ROOT, "crates/sytui-pyo3/Cargo.toml"),
      "--interpreter",
      python,
      "--out",
      wheelDirectory,
    ],
    ROOT,
    environment,
  );
  const wheel = directoryEntries(wheelDirectory).find((name) => name.endsWith(".whl"));
  if (wheel === undefined) throw new Error("Maturin did not produce a Python wheel");
  const wheelPath = join(wheelDirectory, wheel);
  runChecked(
    python,
    ["-m", "venv", virtualEnvironment],
    ROOT,
    {},
    BUILD_TIMEOUT_MS,
    "Python venv creation",
  );
  const executable = join(virtualEnvironment, "bin", "python");
  runChecked(
    executable,
    ["-m", "pip", "install", "--no-index", "--no-deps", wheelPath],
    ROOT,
    { PIP_NO_INDEX: "1" },
    BUILD_TIMEOUT_MS,
    "Python wheel installation",
  );
  const probe = runChecked(
    executable,
    [
      "-c",
      "import importlib.util,sys; print(importlib.util.find_spec('sytui.sytui').origin); print(sys.version.split()[0])",
    ],
    ROOT,
    { PYTHONPATH: "", PYTHONNOUSERSITE: "1" },
    BUILD_TIMEOUT_MS,
    "Python wheel smoke",
  );
  const extension = probe.stdout.trim().split("\n");
  if (extension.length < 2 || !extension[0]?.includes("site-packages"))
    throw new Error("fresh Python wheel was not imported from its isolated environment");
  return {
    executable,
    wheel: wheelPath,
    extension: extension[0],
    version: extension[1],
    buildMs: elapsedMs(started),
  };
}

function buildCabi(cargo, cargoTarget, directory, environment) {
  buildCargo(
    cargo,
    ["build", "--offline", "--locked", "--release", "-p", "sytui-cabi"],
    ROOT,
    environment,
  );
  const libraryName = process.platform === "darwin" ? "libsytui_cabi.dylib" : "libsytui_cabi.so";
  const source = join(cargoTarget, "release", libraryName);
  const artifactDirectory = join(directory, "cabi");
  mkdirSync(artifactDirectory, { recursive: true });
  const artifact = join(artifactDirectory, libraryName);
  copyFileSync(source, artifact);
  return { artifact, sha256: hashFile(artifact) };
}

function buildGo(go, binary, directory, cabiArtifact) {
  const cabiDirectory = dirname(cabiArtifact);
  const start = process.hrtime();
  const result = capture(
    go,
    [
      "build",
      "-buildvcs=false",
      "-o",
      binary,
      join(ROOT, "scripts/cross-language-benchmark-go.go"),
    ],
    join(ROOT, "bindings/go"),
    {
      CARGO_NET_OFFLINE: "true",
      CGO_LDFLAGS: `-L${cabiDirectory} -Wl,-rpath,${cabiDirectory}`,
      GOPROXY: "off",
      GOSUMDB: "off",
      GOTOOLCHAIN: "local",
    },
  );
  const buildMs = elapsedMs(start);
  writeFileSync(join(directory, "go-build.log"), result.stdout + result.stderr);
  if (result.status !== 0)
    throw new Error("Go benchmark build failed: " + result.stderr.trim().slice(0, 400));
  return { version: commandOutput(go, ["version"], ROOT), artifact: binary, buildMs };
}

function runGoWorkers({
  binary,
  batchPath,
  directory,
  iterations,
  cabi,
  coldOperations,
  coldSamples,
  warmOperations,
  warmSamples,
}) {
  const environment = isolatedGoEnvironment(process.env, cabi.artifact);
  verifyGoArtifactLoad(
    binary,
    batchPath,
    directory,
    cabi,
    environment,
    coldOperations,
    coldSamples,
  );
  assertFileSha256(cabi.artifact, cabi.sha256, "Go C ABI");
  const cold = runWorker(
    "go",
    binary,
    ["--cold", batchPath],
    ROOT,
    directory,
    1,
    coldOperations,
    coldSamples,
    environment,
  );
  assertFileSha256(cabi.artifact, cabi.sha256, "Go C ABI");
  const warm = runWorker(
    "go",
    binary,
    ["--warm", batchPath],
    ROOT,
    directory,
    iterations,
    warmOperations,
    warmSamples,
    environment,
  );
  assertFileSha256(cabi.artifact, cabi.sha256, "Go C ABI");
  assertWorkerArtifact(cold, cabi.artifact, "Go C ABI");
  assertWorkerArtifact(warm, cabi.artifact, "Go C ABI");
  return { cold, warm };
}

function verifyGoArtifactLoad(
  binary,
  batchPath,
  directory,
  cabi,
  environment,
  operations,
  samples,
) {
  assertFileSha256(cabi.artifact, cabi.sha256, "Go C ABI");
  const loaderTracePath = join(directory, "go-load-probe-loader");
  const loaderEnvironment =
    process.platform === "darwin"
      ? { ...environment, DYLD_PRINT_LIBRARIES: "1" }
      : process.platform === "linux"
        ? { ...environment, LD_DEBUG: "libs", LD_DEBUG_OUTPUT: loaderTracePath }
        : (() => {
            throw new Error(`Go C ABI load proof is unsupported on ${process.platform}`);
          })();
  const run = timed(binary, ["--cold", batchPath], ROOT, loaderEnvironment, COLD_TIMEOUT_MS);
  if (run.status !== 0) throw new Error(`Go C ABI load probe failed (${run.status})`);
  const value = JSON.parse(run.stdout);
  validateWorkerOutput(value, "go", operations, samples);
  assertWorkerArtifact({ value }, cabi.artifact, "Go C ABI load probe");
  let trace = run.stderr;
  if (process.platform === "linux") {
    const traceName = directoryEntries(directory).find((name) =>
      name.startsWith("go-load-probe-loader."),
    );
    if (traceName === undefined) throw new Error("glibc did not produce the Go C ABI load trace");
    trace = readFileSync(join(directory, traceName), "utf8");
  }
  const loadedPath = observedLoadedArtifact(trace, cabi.artifact, process.platform);
  if (loadedPath === undefined) throw new Error("Go did not load the isolated C ABI artifact");
  assertFileSha256(cabi.artifact, cabi.sha256, "Go C ABI");
  writeFileSync(
    join(directory, "go-load-probe.json"),
    JSON.stringify({ path: cabi.artifact, sha256: cabi.sha256, loaded: loadedPath }, null, 2) +
      "\n",
  );
}

export function isolatedGoEnvironment(environment, artifact, platform = process.platform) {
  if (typeof artifact !== "string" || artifact.length === 0)
    throw new Error("Go C ABI artifact path is missing");
  const isolated = Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) => !name.startsWith("LD_") && !name.startsWith("DYLD_"),
    ),
  );
  if (platform === "darwin") {
    return {
      ...isolated,
      SYTUI_CABI_ARTIFACT: artifact,
      DYLD_LIBRARY_PATH: dirname(artifact),
      DYLD_INSERT_LIBRARIES: "",
    };
  }
  if (platform === "linux") {
    return {
      ...isolated,
      SYTUI_CABI_ARTIFACT: artifact,
      LD_LIBRARY_PATH: dirname(artifact),
    };
  }
  throw new Error(`Go C ABI load proof is unsupported on ${platform}`);
}

export function observedLoadedArtifact(trace, artifact, platform = process.platform) {
  const lines = trace.split(/\r?\n/u).map((line) => line.trim());
  if (platform === "darwin") return lines.find((line) => line.endsWith(artifact));
  if (platform === "linux") {
    return lines
      .map((line) => line.match(/^(?:\d+:\s+)?calling init: (.*)$/u)?.[1])
      .find((path) => path === artifact);
  }
  throw new Error(`Go C ABI load proof is unsupported on ${platform}`);
}

function buildRust(cargo, cargoTarget, directory, environment) {
  const helper = join(directory, "rust-helper");
  mkdirSync(join(helper, "src"), { recursive: true });
  writeFileSync(
    join(helper, "src/main.rs"),
    readFileSync(join(ROOT, "scripts/cross-language-benchmark-rust.rs")),
  );
  writeFileSync(
    join(helper, "Cargo.toml"),
    [
      "[package]",
      'name = "sytui-language-overhead"',
      'version = "0.0.0"',
      'edition = "2021"',
      "[workspace]",
      "[dependencies]",
      `sytui-native-session = { path = ${JSON.stringify(join(ROOT, "crates/sytui-native-session"))}, default-features = false }`,
      "",
    ].join("\n"),
  );
  copyFileSync(join(ROOT, "Cargo.lock"), join(helper, "Cargo.lock"));
  const start = process.hrtime();
  const result = capture(
    cargo,
    ["build", "--offline", "--release", "--manifest-path", join(helper, "Cargo.toml")],
    ROOT,
    environment,
  );
  const buildMs = elapsedMs(start);
  writeFileSync(join(directory, "rust-build.log"), result.stdout + result.stderr);
  if (result.status !== 0)
    throw new Error("Rust benchmark build failed: " + result.stderr.trim().slice(0, 400));
  const artifact = join(cargoTarget, "release/sytui-language-overhead");
  const sha256 = hashFile(artifact);
  if (sha256 === null) throw new Error("Rust NativeSession worker artifact is missing");
  return {
    version: commandOutput("rustc", ["--version"], ROOT),
    artifact,
    sha256,
    buildMs,
  };
}

function workerResult(cold, warm, version = null, artifact = null, buildMs = null) {
  const artifactPath = artifact ?? warm.value.artifactPath ?? warm.value.modulePath ?? null;
  const observation = cold.value.samples[0];
  if (observation === undefined || cold.value.samples.length !== 1) {
    throw new Error("cold run must contain exactly one commit observation");
  }
  return {
    version: version ?? warm.value.version,
    artifact: artifactPath === null ? null : { path: artifactPath, sha256: hashFile(artifactPath) },
    buildMs,
    cold: {
      processWallMs: cold.wallMs,
      observationNs: observation.elapsedNs,
      wireBytes: observation.wireBytes,
      sampleCount: 1,
    },
    warm: summarizeSamples(warm.value.samples),
  };
}

function assertWorkerArtifact(worker, artifactPath, label, field = "artifactPath") {
  const reportedPath = worker.value[field];
  if (typeof reportedPath !== "string" || resolve(reportedPath) !== resolve(artifactPath)) {
    throw new Error(`${label} worker did not load the artifact built for this run`);
  }
}

function assertFileSha256(path, expected, label) {
  if (hashFile(path) !== expected) throw new Error(`${label} changed during the benchmark`);
}

function timed(command, args, cwd, env, timeout) {
  const start = process.hrtime();
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  const wallMs = elapsedNanoseconds(start) / 1_000_000;
  if (result.error !== undefined)
    return { status: 1, stdout: "", stderr: result.error.message, wallMs };
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    wallMs,
  };
}

function parseIterations(value) {
  const iterations = value === undefined ? DEFAULT_ITERATIONS : Number(value);
  if (!Number.isInteger(iterations) || iterations < 10 || iterations > 100) {
    throw new Error("usage: cross-language-benchmark.mjs [iterations: 10..100]");
  }
  return iterations;
}

function findExecutable(candidates, versionArgs = ["--version"]) {
  for (const candidate of candidates) {
    const result = spawnSync(candidate, versionArgs, {
      encoding: "utf8",
      timeout: 10_000,
      windowsHide: true,
    });
    if (result.error === undefined && result.status === 0) return candidate;
  }
  return null;
}

function findPython() {
  const candidates =
    process.env.SYTUI_PYTHON === undefined
      ? ["python3.12", "python3", "python"]
      : [process.env.SYTUI_PYTHON];
  const python = findExecutable(candidates);
  if (python === null) throw new Error("Python 3.12 or SYTUI_PYTHON is unavailable");
  return python;
}

function commandOutput(command, args, cwd) {
  const result = capture(command, args, cwd);
  if (result.status !== 0) throw new Error(`${command} ${args[0]} failed`);
  return (result.stdout ?? "").trim();
}

function capture(command, args, cwd, env = {}) {
  return spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: BUILD_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
}

function runChecked(command, args, cwd, environment, timeout, label) {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...environment },
    encoding: "utf8",
    timeout,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `${label} failed: ${(result.stderr ?? result.error?.message ?? "").trim().slice(0, 400)}`,
    );
  }
  return result;
}

function buildCargo(cargo, args, cwd, environment) {
  const result = capture(cargo, args, cwd, environment);
  if (result.status !== 0)
    throw new Error(
      `Cargo ${args.slice(0, 2).join(" ")} failed: ${result.stderr.trim().slice(0, 400)}`,
    );
  return result;
}

function buildMaturin(python, args, cwd, environment) {
  const maturin = findExecutable(["maturin"]);
  if (maturin !== null) return buildCargoLike(maturin, args, cwd, environment, "Maturin");
  const uv = findExecutable(["uv"]);
  if (uv === null) throw new Error("Maturin or uv is unavailable for a fresh Python wheel build");
  return buildCargoLike(
    uv,
    [
      "tool",
      "run",
      "--offline",
      "--from",
      "maturin==1.9.4",
      "--python",
      python,
      "maturin",
      ...args,
    ],
    cwd,
    environment,
    "Maturin",
  );
}

function buildCargoLike(command, args, cwd, environment, label) {
  const result = capture(command, args, cwd, environment);
  if (result.status !== 0)
    throw new Error(`${label} build failed: ${result.stderr.trim().slice(0, 400)}`);
  return result;
}

function elapsedMs(start) {
  return elapsedNanoseconds(start) / 1_000_000;
}

function elapsedNanoseconds(start) {
  const [seconds, nanoseconds] = process.hrtime(start);
  return seconds * 1_000_000_000 + nanoseconds;
}

function directoryEntries(path) {
  return readdirSync(path);
}

function hashFile(path) {
  if (!existsSync(path)) return null;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
