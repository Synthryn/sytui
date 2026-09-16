import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import {
  loadPairedAdapter,
  runPairedBenchmark,
  selectPairedScenarios,
  type PairedBenchmarkOptions,
  type PairedScenarioId,
} from "../benchmarks/paired-opentui/index.ts";

interface CliOptions {
  readonly sytuiAdapter: string;
  readonly opentuiAdapter: string;
  readonly scenarios: readonly PairedScenarioId[];
  readonly seed: number;
  readonly samples: number;
  readonly warmup: number;
  readonly bootstrapResamples: number;
  readonly output: string | null;
}

const HELP = `Usage: npm run benchmark:paired-opentui -- --sytui-adapter PATH --opentui-adapter PATH [options]

Options:
  --scenario ID             Run one common scenario (repeatable)
  --seed N                  Unsigned 32-bit ordering seed (default: 871119)
  --samples N               Timed pairs per scenario (default: 5)
  --warmup N                Untimed pairs per scenario (default: 1)
  --bootstrap-resamples N   Bootstrap resamples (default: 1000)
  --output PATH             Also write the machine JSON report to PATH
  --help                    Show this help

Adapters are caller-owned modules. The harness never clones, installs, or vendors OpenTUI.
`;

function integerArgument(value: string, label: string): number {
  if (!/^\d+$/u.test(value)) throw new Error(`${label} must be a non-negative integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${label} is too large`);
  return parsed;
}

function scenarioId(value: string): PairedScenarioId {
  if (value !== "stack-layout" && value !== "wrapped-text" && value !== "focus-input") {
    throw new Error(`unknown scenario ${value}`);
  }
  return value;
}

function parseArgs(argv: readonly string[]): CliOptions | null {
  let sytuiAdapter: string | null = null;
  let opentuiAdapter: string | null = null;
  const scenarios: PairedScenarioId[] = [];
  let seed = 871119;
  let samples = 5;
  let warmup = 1;
  let bootstrapResamples = 1_000;
  let output: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    switch (argument) {
      case "--help":
        return null;
      case "--sytui-adapter":
        sytuiAdapter = argv[++index] ?? null;
        break;
      case "--opentui-adapter":
        opentuiAdapter = argv[++index] ?? null;
        break;
      case "--scenario": {
        const value = argv[++index];
        if (value === undefined) throw new Error("--scenario requires an ID");
        scenarios.push(scenarioId(value));
        break;
      }
      case "--seed":
        seed = integerArgument(argv[++index] ?? "", "seed");
        break;
      case "--samples":
        samples = integerArgument(argv[++index] ?? "", "samples");
        break;
      case "--warmup":
        warmup = integerArgument(argv[++index] ?? "", "warmup");
        break;
      case "--bootstrap-resamples":
        bootstrapResamples = integerArgument(argv[++index] ?? "", "bootstrap-resamples");
        break;
      case "--output":
        output = argv[++index] ?? null;
        break;
      default:
        throw new Error(`unknown option ${argument ?? ""}`);
    }
  }
  if (sytuiAdapter === null || opentuiAdapter === null) {
    throw new Error("both --sytui-adapter and --opentui-adapter are required");
  }
  return Object.freeze({
    bootstrapResamples,
    opentuiAdapter,
    output,
    samples,
    scenarios: Object.freeze(scenarios),
    seed,
    sytuiAdapter,
    warmup,
  });
}

function writeMachineJson(value: unknown, output: string | null): void {
  const json = `${JSON.stringify(value)}\n`;
  if (output !== null) {
    const path = resolve(output);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, json, "utf8");
  }
  process.stdout.write(json);
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed === null) {
    process.stdout.write(HELP);
    return;
  }
  const [sytui, opentui] = await Promise.all([
    loadPairedAdapter(parsed.sytuiAdapter, "sytui"),
    loadPairedAdapter(parsed.opentuiAdapter, "opentui"),
  ]);
  const options: PairedBenchmarkOptions = {
    adapters: [sytui, opentui],
    bootstrapResamples: parsed.bootstrapResamples,
    samples: parsed.samples,
    scenarios: selectPairedScenarios(parsed.scenarios),
    seed: parsed.seed,
    warmup: parsed.warmup,
  };
  const report = await runPairedBenchmark(options);
  writeMachineJson(report, parsed.output);
}

try {
  await main();
} catch (cause: unknown) {
  const message =
    cause instanceof Error && cause.message.length > 0 ? cause.message : "unknown error";
  process.stderr.write(
    `${JSON.stringify({ code: "SYTUI_PAIRED_OPENTUI_CLI_ERROR", format: "sytui.paired-opentui-error", message, status: "error" })}\n`,
  );
  process.exitCode = 1;
}
