#!/usr/bin/env node
// Paired commit-completion campaign over 100 / 1000 / 5000-node scenes.
//
//   node scripts/bench/completion.mjs [--artifact sytui-napi.node] [--baseline other.node]
//        [--repeats N] [--samples N] [--warmup N] [--sizes 100,1000,5000] [--out FILE]
//        [--aa] [--aa-spread PERCENT]
//
// `--aa` compares the artifact with a byte-identical copy of itself and reports the spread of the
// gate statistic; pass that figure back as `--aa-spread` so the gate judges above this machine's noise.
//
// Repeats default to SYTUI_BENCH_COMPLETION_REPEATS (20). One sample is one
// completed one-leaf text commit: submit, waitForCommit, then event and output
// drain. For every size and repeat the modes run back to back on fresh headless
// sessions with alternating order, so slow host drift lands on both sides:
//   disarmed  completion receipts never enabled (the production default)
//   armed     enableCompletionReceipts() before the scene is built
//   baseline  optional artifact built without completion receipts, never armed
// The machine is shared, so every sample records process CPU time (all threads,
// so the Rust worker is included) beside wall time, and the report carries the
// load average at start and end. Node-side submit/wait/drain shares come from
// one JavaScript monotonic clock; Rust phases come only from the receipt and are
// never derived from JavaScript clocks. The wait share minus the Rust receipt
// total is reported as an unmeasured residual (thread wake and handoff).
//
// Needs built packages (`pnpm run build:typescript`) for the mutation encoder and
// either `--artifact` or a release build of sytui-napi under CARGO_TARGET_DIR.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const DEFAULT_SIZES = [100, 1000, 5000];
const RECORD_BUDGET = 3000;
const SECTION_WIDTH = 49;
const PHASES = [
  "apply",
  "style",
  "layout",
  "composition",
  "damage",
  "output",
  "receipt",
  "scheduling",
];
const GATE_PERCENT = 1;

export function parseArgs(argv, environment = process.env) {
  const options = {
    artifact: undefined,
    baseline: undefined,
    repeats: Number(environment.SYTUI_BENCH_COMPLETION_REPEATS ?? 20),
    samples: 30,
    warmup: 5,
    sizes: DEFAULT_SIZES,
    out: undefined,
    aa: false,
    aaSpread: 0,
  };
  const numeric = new Set(["--repeats", "--samples", "--warmup"]);
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--aa") {
      options.aa = true;
      continue;
    }
    if (!["--artifact", "--baseline", "--sizes", "--out", "--aa-spread", ...numeric].includes(flag))
      throw new Error(`unknown argument ${flag}`);
    const value = argv[(index += 1)];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (numeric.has(flag)) options[flag.slice(2)] = Number(value);
    else if (flag === "--sizes") options.sizes = value.split(",").map(Number);
    else if (flag === "--aa-spread") options.aaSpread = Number(value);
    else options[flag.slice(2)] = value;
  }
  for (const key of ["repeats", "samples", "warmup"]) {
    const minimum = key === "warmup" ? 0 : 1;
    if (!Number.isInteger(options[key]) || options[key] < minimum)
      throw new Error(`--${key} must be an integer of at least ${minimum}`);
  }
  if (!(options.aaSpread >= 0)) throw new Error("--aa-spread must be a percentage");
  if (options.sizes.some((size) => !Number.isInteger(size) || size < 3 || size > 20000))
    throw new Error("--sizes must be integers between 3 and 20000");
  return options;
}

/** Nearest-rank percentile of a numeric list; `fraction` in (0, 1]. */
export function percentile(values, fraction) {
  if (values.length === 0) throw new Error("percentile of an empty list");
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)];
}

const handle = (node) => ({ session: 1n, node: BigInt(node), generation: 1n });

/**
 * Batches that build a scene of exactly `nodeCount` nodes: one root, section
 * views under it, and text leaves under the sections. Returns the batches in
 * commit order and the leaf handles' node ids.
 */
export function sceneOperations(nodeCount) {
  const operations = [{ kind: "create-root", handle: handle(1) }];
  const leaves = [];
  let next = 2;
  let section = null;
  let inSection = 0;
  while (next <= nodeCount) {
    if (section === null || inSection === SECTION_WIDTH) {
      section = next;
      inSection = 0;
      operations.push(
        { kind: "create-view", handle: handle(section), parent: handle(1) },
        { kind: "append", parent: handle(1), child: handle(section) },
      );
    } else {
      leaves.push(next);
      inSection += 1;
      operations.push(
        {
          kind: "create-text",
          handle: handle(next),
          parent: handle(section),
          text: `row ${next}`,
        },
        { kind: "append", parent: handle(section), child: handle(next) },
      );
    }
    next += 1;
  }
  return { operations, leaves };
}

/** Split operations into commits of at most `budget` records, each ending in a commit. */
export function chunkBatches(operations, firstTransaction, budget = RECORD_BUDGET) {
  const batches = [];
  let transaction = firstTransaction;
  for (let start = 0; start < operations.length; start += budget) {
    batches.push({
      transaction,
      operations: [...operations.slice(start, start + budget), { kind: "commit", transaction }],
    });
    transaction += 1n;
  }
  return batches;
}

export function leafUpdate(leaf, transaction, tick) {
  return {
    transaction,
    operations: [
      {
        kind: "set-text",
        handle: handle(leaf),
        text: `tick ${String(tick).padStart(6, "0")}`,
      },
      { kind: "commit", transaction },
    ],
  };
}

/** Summarize measured samples; `receipts` may be empty for an unarmed mode. */
export function summarize(samples) {
  const column = (key) => samples.map((sample) => sample[key]);
  const sum = (key) => column(key).reduce((total, value) => total + value, 0);
  const wallTotal = sum("wallNs");
  const summary = {
    samples: samples.length,
    wallNs: {
      p50: percentile(column("wallNs"), 0.5),
      p95: percentile(column("wallNs"), 0.95),
    },
    cpuMicros: {
      p50: percentile(column("cpuMicros"), 0.5),
      p95: percentile(column("cpuMicros"), 0.95),
    },
    nodeShares: {
      submit: sum("submitNs") / wallTotal,
      wait: sum("waitNs") / wallTotal,
      drain: sum("drainNs") / wallTotal,
      untimedWithinWall: 1 - (sum("submitNs") + sum("waitNs") + sum("drainNs")) / wallTotal,
    },
    nodeP50Ns: {
      submit: percentile(column("submitNs"), 0.5),
      wait: percentile(column("waitNs"), 0.5),
      drain: percentile(column("drainNs"), 0.5),
    },
    rust: null,
  };
  const receipts = samples.map((sample) => sample.receipt).filter((receipt) => receipt !== null);
  if (receipts.length > 0) {
    const rustTotal = percentile(
      receipts.map((receipt) => receipt.totalMicros),
      0.5,
    );
    summary.rust = {
      receipts: receipts.length,
      totalMicrosP50: rustTotal,
      phaseMicrosP50: Object.fromEntries(
        PHASES.map((phase) => [
          phase,
          percentile(
            receipts.map((receipt) => receipt[`${phase}Micros`]),
            0.5,
          ),
        ]),
      ),
      // Wake, queue handoff, and sub-microsecond truncation: not a Rust phase.
      unmeasuredResidualMicrosP50: summary.nodeP50Ns.wait / 1000 - rustTotal,
    };
  }
  return summary;
}

/** Percentage by which `candidate` exceeds `reference`. */
export function deltaPercent(candidate, reference) {
  return ((candidate - reference) / reference) * 100;
}

/**
 * Compare two modes over the same repeats: the median of the per-repeat paired
 * p95 deltas, which does not let one noisy repeat decide the gate.
 */
export function pairedDelta(runs, candidate, reference, metric) {
  const deltas = runs.map((run) =>
    deltaPercent(summarize(run[candidate])[metric].p95, summarize(run[reference])[metric].p95),
  );
  return { medianP95DeltaPercent: percentile(deltas, 0.5), perRepeat: deltas };
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function fileSha256(path) {
  return sha256(readFileSync(path));
}

function elapsedNs(start) {
  const [seconds, nanoseconds] = process.hrtime(start);
  return seconds * 1_000_000_000 + nanoseconds;
}

function settle(native, encode, batch, armed) {
  const bytes = Buffer.from(encode({ operations: batch.operations }));
  const transaction = batch.transaction.toString();
  const cpuStart = process.cpuUsage();
  const wallStart = process.hrtime();
  const ack = native.commit(bytes);
  const submitNs = elapsedNs(wallStart);
  if (ack.accepted !== true || ack.transaction !== transaction)
    throw new Error(`commit ${transaction} was not accepted`);
  const waitStart = process.hrtime();
  if (native.waitForCommit(transaction) !== true) throw new Error(`commit ${transaction} failed`);
  const waitNs = elapsedNs(waitStart);
  const drainStart = process.hrtime();
  const events = native.drainEvents(1);
  if (events.length !== 1 || events[0]?.transaction !== transaction)
    throw new Error(`commit ${transaction} event mismatch`);
  const chunks = [];
  for (;;) {
    const chunk = native.drainOutputWithProvenance(0xffff_ffff);
    if (chunk === undefined || chunk === null) break;
    chunks.push(Buffer.from(chunk.bytes));
  }
  const drainNs = elapsedNs(drainStart);
  const wallNs = elapsedNs(wallStart);
  const cpu = process.cpuUsage(cpuStart);
  const frameHash = events[0].applied?.nativeFrame?.frameHash;
  if (typeof frameHash !== "string") throw new Error(`commit ${transaction} has no frame hash`);
  const rustReceipt = armed ? native.completionReceipt(transaction) : null;
  if (armed && (rustReceipt === null || rustReceipt === undefined))
    throw new Error(`commit ${transaction} has no completion receipt`);
  return {
    wallNs,
    submitNs,
    waitNs,
    drainNs,
    cpuMicros: cpu.user + cpu.system,
    frameHash,
    outputHash: sha256(Buffer.concat(chunks)),
    receipt: armed ? receiptNumbers(rustReceipt) : null,
  };
}

function receiptNumbers(receipt) {
  const numbers = { totalMicros: Number(receipt.totalMicros) };
  for (const phase of PHASES) numbers[`${phase}Micros`] = Number(receipt[`${phase}Micros`]);
  if (PHASES.reduce((total, phase) => total + numbers[`${phase}Micros`], 0) !== numbers.totalMicros)
    throw new Error("completion receipt phases do not sum to their total");
  return numbers;
}

function runMode({ binding, encode, mode, size, options }) {
  const native = binding.create({ headless: true });
  const armed = mode === "armed";
  try {
    if (armed) native.enableCompletionReceipts();
    const scene = sceneOperations(size);
    let transaction = 1n;
    for (const batch of chunkBatches(scene.operations, transaction)) {
      settle(native, encode, batch, armed);
      transaction = batch.transaction + 1n;
    }
    const measured = [];
    for (let tick = 0; tick < options.warmup + options.samples; tick += 1) {
      const leaf = scene.leaves[(tick * 7919) % scene.leaves.length];
      const sample = settle(native, encode, leafUpdate(leaf, transaction, tick), armed);
      transaction += 1n;
      if (tick >= options.warmup) measured.push(sample);
    }
    return measured;
  } finally {
    native.dispose();
  }
}

function assertSameOutput(reference, other, label) {
  for (const [index, sample] of reference.entries()) {
    const peer = other[index];
    if (peer.frameHash !== sample.frameHash || peer.outputHash !== sample.outputHash)
      throw new Error(`${label}: sample ${index} produced different frame or output bytes`);
  }
}

function runCampaign({ artifact, baseline, encode, options }) {
  const require = createRequire(import.meta.url);
  const bindings = {
    disarmed: require(resolve(artifact)),
    armed: require(resolve(artifact)),
  };
  if (baseline !== undefined) bindings.baseline = require(resolve(baseline));
  const modes = Object.keys(bindings);
  const report = { loadAverageStart: os.loadavg(), sizes: {} };
  for (const size of options.sizes) {
    const runs = [];
    for (let repeat = 0; repeat < options.repeats; repeat += 1) {
      const order = repeat % 2 === 0 ? modes : modes.toReversed();
      const run = {};
      for (const mode of order)
        run[mode] = runMode({
          binding: bindings[mode],
          encode,
          mode,
          size,
          options,
        });
      for (const mode of modes.filter((candidate) => candidate !== "disarmed"))
        assertSameOutput(run.disarmed, run[mode], `${size} nodes, repeat ${repeat}, ${mode}`);
      runs.push(run);
    }
    const pooled = Object.fromEntries(
      modes.map((mode) => [mode, summarize(runs.flatMap((run) => run[mode]))]),
    );
    report.sizes[size] = {
      pooled,
      armedVersusDisarmed: {
        cpu: pairedDelta(runs, "armed", "disarmed", "cpuMicros"),
        wall: pairedDelta(runs, "armed", "disarmed", "wallNs"),
      },
      disarmedVersusBaseline:
        baseline === undefined
          ? null
          : {
              cpu: pairedDelta(runs, "disarmed", "baseline", "cpuMicros"),
              wall: pairedDelta(runs, "disarmed", "baseline", "wallNs"),
            },
    };
  }
  report.loadAverageEnd = os.loadavg();
  if (options.aa) report.aaSpreadPercent = aaSpread(report);
  else report.gate = gate(report, baseline !== undefined, options.aaSpread);
  return report;
}

/** The largest movement of the gate statistic between two copies of one binary. */
export function aaSpread(report) {
  return Math.max(
    ...Object.values(report.sizes).map((entry) =>
      Math.abs(entry.disarmedVersusBaseline.cpu.medianP95DeltaPercent),
    ),
  );
}

/** The disabled-versus-baseline p95 gate, on CPU time (wall time on a shared host is advisory). */
export function gate(report, hasBaseline, spreadPercent = 0) {
  const percent = Math.max(GATE_PERCENT, 2 * spreadPercent);
  if (!hasBaseline)
    return {
      status: "not-evaluated",
      reason: "no --baseline artifact was supplied",
      percent,
    };
  const deltas = Object.entries(report.sizes).map(([size, entry]) => [
    size,
    entry.disarmedVersusBaseline.cpu.medianP95DeltaPercent,
  ]);
  return {
    status: deltas.every(([, delta]) => delta <= percent) ? "pass" : "fail",
    percent,
    medianP95CpuDeltaPercentBySize: Object.fromEntries(deltas),
  };
}

function buildArtifact() {
  const target = process.env.CARGO_TARGET_DIR ?? join(ROOT, "target");
  const result = spawnSync(
    "cargo",
    [
      "build",
      "--locked",
      "--release",
      "-p",
      "sytui-napi",
      "--jobs",
      process.env.CARGO_BUILD_JOBS ?? "4",
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...process.env, CARGO_INCREMENTAL: "0" },
    },
  );
  if (result.status !== 0) throw new Error(`cargo build failed:\n${result.stderr}`);
  const name = process.platform === "darwin" ? "libsytui_napi.dylib" : "libsytui_napi.so";
  return privateCopy(join(target, "release", name));
}

/** A copy under its own path loads as a second module instance. */
function privateCopy(artifact) {
  const copy = join(mkdtempSync(join(os.tmpdir(), "sytui-completion-")), "sytui-napi.node");
  copyFileSync(artifact, copy);
  return copy;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { encodeSliceMutationBatch, SLICE_PROTOCOL_REVISION } = await import(
    new URL("packages/sytui/dist/jsx/mutation-slice.js", `file://${ROOT}/`).href
  );
  const artifact = options.artifact ?? buildArtifact();
  if (options.aa) {
    if (options.baseline !== undefined) throw new Error("--aa takes no --baseline");
    options.baseline = privateCopy(artifact);
  }
  const report = {
    machine: {
      cpu: os.cpus()[0]?.model,
      cores: os.cpus().length,
      platform: `${os.platform()}-${os.arch()}`,
      node: process.version,
    },
    method:
      "paired fresh-session runs, alternating mode order; sample = one-leaf text commit; submit/wait/drain from one JS hrtime clock, CPU = process.cpuUsage over the whole sample (all threads)",
    options: { ...options, out: undefined },
    artifact: { path: resolve(artifact), sha256: fileSha256(artifact) },
    baselineArtifact:
      options.baseline === undefined
        ? null
        : {
            path: resolve(options.baseline),
            sha256: fileSha256(options.baseline),
          },
    ...runCampaign({
      artifact,
      baseline: options.baseline,
      encode: (batch) =>
        encodeSliceMutationBatch({ revision: SLICE_PROTOCOL_REVISION, ...batch }),
      options,
    }),
  };
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (options.out) writeFileSync(options.out, text);
  else process.stdout.write(text);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
