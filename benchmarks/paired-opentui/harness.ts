import { performance } from "node:perf_hooks";

import {
  createPairedProvenance,
  validatePairedAdapter,
  type PairedProvenanceOptions,
} from "./provenance.ts";
import { PAIRED_COMMON_SCENARIOS } from "./scenarios.ts";
import { validatePairedObservation } from "./validator.ts";
import {
  OPENTUI_PINNED_REVISION,
  OPENTUI_SOURCE_URL,
  PAIRED_OPENTUI_HARNESS_REVISION,
  PAIRED_OPENTUI_SCENARIO_REVISION,
  type PairedAdapterContext,
  type PairedBenchmarkAdapter,
  type PairedBenchmarkReport,
  type PairedEngine,
  type PairedGapQuality,
  type PairedRunOrder,
  type PairedSampleEvidence,
  type PairedScenario,
  type PairedScenarioReport,
  type PairedTimingSummary,
} from "./types.ts";

const MAX_SCENARIOS = 16;
const MAX_SAMPLES = 100;
const MAX_WARMUP = 10;
const MAX_BOOTSTRAP_RESAMPLES = 20_000;

export class PairedBenchmarkError extends Error {
  readonly code = "SYTUI_PAIRED_BENCHMARK_INVALID" as const;

  constructor(message: string) {
    super(message);
    this.name = "PairedBenchmarkError";
  }
}

export interface PairedBenchmarkOptions {
  readonly adapters: readonly PairedBenchmarkAdapter[];
  readonly scenarios?: readonly PairedScenario[];
  readonly seed?: number;
  readonly samples?: number;
  readonly warmup?: number;
  readonly bootstrapResamples?: number;
  readonly nowMicros?: () => number;
  readonly provenance?: PairedBenchmarkReport["provenance"];
  readonly provenanceOptions?: PairedProvenanceOptions;
}

interface TimedObservation {
  readonly durationMicros: number;
  readonly semanticHash: string;
}

function bounded(value: number, label: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new PairedBenchmarkError(
      `${label} must be an integer from ${minimum} through ${maximum}`,
    );
  }
  return value;
}

function boundedSeed(value: number | undefined): number {
  const seed = value ?? 871119;
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffff_ffff) {
    throw new PairedBenchmarkError("seed must be an unsigned 32-bit integer");
  }
  return seed;
}

function wallClockMicros(): number {
  return Math.max(0, Math.round(performance.now() * 1000));
}

function nextRandom(state: number): number {
  let next = state >>> 0;
  next ^= next << 13;
  next ^= next >>> 17;
  next ^= next << 5;
  return next >>> 0;
}

function orderFor(seed: number, scenarioIndex: number, sampleIndex: number): PairedRunOrder {
  if (sampleIndex === 0) return "ab";
  if (sampleIndex === 1) return "ba";
  const mixed =
    (seed ^ Math.imul(scenarioIndex + 1, 0x9e37_79b9) ^ Math.imul(sampleIndex + 1, 0x85eb_ca6b)) >>>
    0;
  return (nextRandom(mixed) & 1) === 0 ? "ab" : "ba";
}

function adapterMap(
  adapters: readonly PairedBenchmarkAdapter[],
): Readonly<Record<PairedEngine, PairedBenchmarkAdapter>> {
  const validated = adapters.map((adapter) => validatePairedAdapter(adapter));
  if (validated.length !== 2) throw new PairedBenchmarkError("exactly two adapters are required");
  const sytui = validated.find((adapter) => adapter.manifest.engine === "sytui");
  const opentui = validated.find((adapter) => adapter.manifest.engine === "opentui");
  if (sytui === undefined || opentui === undefined) {
    throw new PairedBenchmarkError(
      "the adapter pair must contain one sytui and one opentui adapter",
    );
  }
  if (opentui.manifest.sourceRevision !== OPENTUI_PINNED_REVISION) {
    throw new PairedBenchmarkError(`OpenTUI adapter must pin ${OPENTUI_PINNED_REVISION}`);
  }
  return Object.freeze({ opentui, sytui });
}

function validateScenarios(scenarios: readonly PairedScenario[]): readonly PairedScenario[] {
  if (scenarios.length === 0 || scenarios.length > MAX_SCENARIOS) {
    throw new PairedBenchmarkError(`scenarios must contain one through ${MAX_SCENARIOS} entries`);
  }
  const ids = new Set<string>();
  for (const scenario of scenarios) {
    if (ids.has(scenario.id))
      throw new PairedBenchmarkError(`scenario ${scenario.id} is duplicated`);
    ids.add(scenario.id);
    if (
      !Number.isSafeInteger(scenario.viewport.columns) ||
      !Number.isSafeInteger(scenario.viewport.rows) ||
      scenario.viewport.columns < 1 ||
      scenario.viewport.rows < 1
    ) {
      throw new PairedBenchmarkError(`scenario ${scenario.id} has an invalid viewport`);
    }
  }
  return Object.freeze([...scenarios]);
}

function adapterContext(
  phase: PairedAdapterContext["phase"],
  seed: number,
  pairIndex: number,
  sampleIndex: number,
  order: PairedRunOrder,
): PairedAdapterContext {
  return Object.freeze({ order, pairIndex, phase, sampleIndex, seed });
}

async function runUntimed(
  adapter: PairedBenchmarkAdapter,
  scenario: PairedScenario,
  context: PairedAdapterContext,
  expectedHash: string | null,
): Promise<string> {
  let output: unknown;
  try {
    output = await adapter.run(scenario, context);
  } catch (cause: unknown) {
    const detail = cause instanceof Error && cause.message.length > 0 ? `: ${cause.message}` : "";
    throw new PairedBenchmarkError(`${adapter.manifest.adapterId} failed before timing${detail}`);
  }
  const validation = validatePairedObservation(scenario, output);
  if (!validation.ok) {
    throw new PairedBenchmarkError(
      `${adapter.manifest.adapterId} failed semantic validation before timing: ${validation.error}`,
    );
  }
  if (expectedHash !== null && validation.value.semanticHash !== expectedHash) {
    throw new PairedBenchmarkError(`${adapter.manifest.adapterId} changed its semantic witness`);
  }
  return validation.value.semanticHash;
}

async function runTimed(
  adapter: PairedBenchmarkAdapter,
  scenario: PairedScenario,
  context: PairedAdapterContext,
  nowMicros: () => number,
  expectedHash: string,
): Promise<TimedObservation> {
  const started = nowMicros();
  let output: unknown;
  try {
    output = await adapter.run(scenario, context);
  } catch (cause: unknown) {
    const detail = cause instanceof Error && cause.message.length > 0 ? `: ${cause.message}` : "";
    throw new PairedBenchmarkError(`${adapter.manifest.adapterId} failed during timing${detail}`);
  }
  const elapsed = Math.round(nowMicros() - started);
  if (!Number.isSafeInteger(elapsed) || elapsed < 0) {
    throw new PairedBenchmarkError("benchmark clock must produce a non-decreasing safe duration");
  }
  const validation = validatePairedObservation(scenario, output);
  if (!validation.ok) {
    throw new PairedBenchmarkError(
      `${adapter.manifest.adapterId} returned invalid timed output: ${validation.error}`,
    );
  }
  if (validation.value.semanticHash !== expectedHash) {
    throw new PairedBenchmarkError(
      `${adapter.manifest.adapterId} changed its timed semantic witness`,
    );
  }
  return Object.freeze({ durationMicros: elapsed, semanticHash: validation.value.semanticHash });
}

function percentile(values: readonly number[], ratio: number): number {
  if (values.length === 0) return 0;
  const ordered = [...values].toSorted((left, right) => left - right);
  const index = Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * ratio) - 1));
  return ordered[index] ?? 0;
}

function timingSummary(values: readonly number[]): PairedTimingSummary {
  const total = values.reduce((sum, value) => sum + value, 0);
  return Object.freeze({
    count: values.length,
    maxMicros: percentile(values, 1),
    meanMicros: values.length === 0 ? 0 : Math.round(total / values.length),
    minMicros: percentile(values, 0),
    p50Micros: percentile(values, 0.5),
    p95Micros: percentile(values, 0.95),
    samplesMicros: Object.freeze([...values]),
  });
}

function bootstrapInterval(
  deltas: readonly number[],
  seed: number,
  resamples: number,
): PairedBenchmarkReport["scenarios"][number]["bootstrap"] {
  const stateSeed = (seed ^ 0xa5a5_5a5a) >>> 0;
  let state = stateSeed === 0 ? 1 : stateSeed;
  const means: number[] = [];
  for (let index = 0; index < resamples; index += 1) {
    let total = 0;
    for (let item = 0; item < deltas.length; item += 1) {
      state = nextRandom(state);
      const selected = deltas[state % deltas.length];
      total += selected ?? 0;
    }
    means.push(Math.round(total / deltas.length));
  }
  return Object.freeze({
    confidence: 0.95,
    deltaDefinition: "sytui-minus-opentui",
    lowerMicros: percentile(means, 0.025),
    resamples,
    seed: stateSeed,
    upperMicros: percentile(means, 0.975),
  });
}

function gapQuality(
  samples: readonly PairedSampleEvidence[],
  preflight: Readonly<Record<PairedEngine, string>>,
): PairedGapQuality {
  const gaps = samples.map((sample) => {
    const maximum = Math.max(1, sample.durationsMicros.sytui, sample.durationsMicros.opentui);
    return Math.abs(sample.deltaMicros) / maximum;
  });
  const orderCounts = {
    ab: samples.filter((sample) => sample.order === "ab").length,
    ba: samples.filter((sample) => sample.order === "ba").length,
  };
  const semanticAgreement = samples.every(
    (sample) =>
      sample.semanticHashes.sytui === preflight.sytui &&
      sample.semanticHashes.opentui === preflight.opentui &&
      preflight.sytui === preflight.opentui,
  );
  return Object.freeze({
    balancedOrders: Math.abs(orderCounts.ab - orderCounts.ba) <= 1,
    completePairs: samples.length,
    maxRelativeGap: percentile(gaps, 1),
    medianRelativeGap: percentile(gaps, 0.5),
    orderCounts: Object.freeze(orderCounts),
    pairCount: samples.length,
    p95RelativeGap: percentile(gaps, 0.95),
    semanticAgreement,
  });
}

async function scenarioReport(
  scenario: PairedScenario,
  scenarioIndex: number,
  adapters: Readonly<Record<PairedEngine, PairedBenchmarkAdapter>>,
  seed: number,
  samples: number,
  warmup: number,
  bootstrapResamples: number,
  nowMicros: () => number,
): Promise<PairedScenarioReport> {
  const preflight = {
    opentui: await runUntimed(
      adapters.opentui,
      scenario,
      adapterContext("preflight", seed, -1, -1, "ab"),
      null,
    ),
    sytui: await runUntimed(
      adapters.sytui,
      scenario,
      adapterContext("preflight", seed, -1, -1, "ab"),
      null,
    ),
  };
  for (let index = 0; index < warmup; index += 1) {
    const order = orderFor(seed, scenarioIndex, index);
    await runUntimed(
      adapters[order === "ab" ? "sytui" : "opentui"],
      scenario,
      adapterContext("warmup", seed, index, index, order),
      preflight[order === "ab" ? "sytui" : "opentui"],
    );
    await runUntimed(
      adapters[order === "ab" ? "opentui" : "sytui"],
      scenario,
      adapterContext("warmup", seed, index, index, order),
      preflight[order === "ab" ? "opentui" : "sytui"],
    );
  }
  const measured: PairedSampleEvidence[] = [];
  for (let index = 0; index < samples; index += 1) {
    const order = orderFor(seed, scenarioIndex, index);
    const firstEngine: PairedEngine = order === "ab" ? "sytui" : "opentui";
    const secondEngine: PairedEngine = firstEngine === "sytui" ? "opentui" : "sytui";
    const first = await runTimed(
      adapters[firstEngine],
      scenario,
      adapterContext("measure", seed, index, index, order),
      nowMicros,
      preflight[firstEngine],
    );
    const second = await runTimed(
      adapters[secondEngine],
      scenario,
      adapterContext("measure", seed, index, index, order),
      nowMicros,
      preflight[secondEngine],
    );
    const durations = {
      opentui: firstEngine === "opentui" ? first.durationMicros : second.durationMicros,
      sytui: firstEngine === "sytui" ? first.durationMicros : second.durationMicros,
    };
    const hashes = {
      opentui: firstEngine === "opentui" ? first.semanticHash : second.semanticHash,
      sytui: firstEngine === "sytui" ? first.semanticHash : second.semanticHash,
    };
    measured.push(
      Object.freeze({
        deltaMicros: durations.sytui - durations.opentui,
        durationsMicros: Object.freeze(durations),
        order,
        sampleIndex: index,
        semanticHashes: Object.freeze(hashes),
      }),
    );
  }
  const sytuiSamples = measured.map((sample) => sample.durationsMicros.sytui);
  const opentuiSamples = measured.map((sample) => sample.durationsMicros.opentui);
  const deltas = measured.map((sample) => sample.deltaMicros);
  return Object.freeze({
    bootstrap: bootstrapInterval(
      deltas,
      seed ^ Math.imul(scenarioIndex + 1, 0x27d4_eb2d),
      bootstrapResamples,
    ),
    delta: timingSummary(deltas),
    pairGapQuality: gapQuality(measured, preflight),
    preflightSemanticHashes: Object.freeze(preflight),
    samples: Object.freeze(measured),
    scenario,
    timing: Object.freeze({
      opentui: timingSummary(opentuiSamples),
      sytui: timingSummary(sytuiSamples),
    }),
  });
}

export async function runPairedBenchmark(
  options: PairedBenchmarkOptions,
): Promise<PairedBenchmarkReport> {
  const seed = boundedSeed(options.seed);
  const samples = bounded(options.samples ?? 5, "samples", 1, MAX_SAMPLES);
  const warmup = bounded(options.warmup ?? 1, "warmup", 0, MAX_WARMUP);
  const bootstrapResamples = bounded(
    options.bootstrapResamples ?? 1_000,
    "bootstrapResamples",
    1,
    MAX_BOOTSTRAP_RESAMPLES,
  );
  const adapters = adapterMap(options.adapters);
  const scenarios = validateScenarios(options.scenarios ?? PAIRED_COMMON_SCENARIOS);
  const provenance =
    options.provenance ??
    createPairedProvenance(Object.values(adapters), options.provenanceOptions);
  const nowMicros = options.nowMicros ?? wallClockMicros;
  const reports: PairedScenarioReport[] = [];
  for (let index = 0; index < scenarios.length; index += 1) {
    const scenario = scenarios[index];
    if (scenario === undefined)
      throw new PairedBenchmarkError("scenario disappeared during execution");
    reports.push(
      await scenarioReport(
        scenario,
        index,
        adapters,
        seed,
        samples,
        warmup,
        bootstrapResamples,
        nowMicros,
      ),
    );
  }
  return Object.freeze({
    bootstrapResamples,
    claim: "descriptive-only",
    format: "sytui.paired-opentui-benchmark",
    harnessRevision: PAIRED_OPENTUI_HARNESS_REVISION,
    opentui: Object.freeze({ pinnedRevision: OPENTUI_PINNED_REVISION, source: OPENTUI_SOURCE_URL }),
    provenance,
    samples,
    scenarioRevision: PAIRED_OPENTUI_SCENARIO_REVISION,
    scenarios: Object.freeze(reports),
    seed,
    warmup,
  });
}
