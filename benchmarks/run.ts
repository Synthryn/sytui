import {
  BenchmarkFailure,
  createAttestedNativeAdapterProbe,
  runHitTestBenchmarks,
  runTierABenchmarks,
} from "@sytui/testing";
import { runLargeListHostBenchmark } from "./large-list-host.ts";

declare const process: {
  readonly argv: readonly string[];
  readonly stdout: Readonly<{ write(value: string): boolean }>;
  readonly stderr: Readonly<{ write(value: string): boolean }>;
  exitCode: number;
};

const focused = process.argv.includes("--focused");
const adapterProbe = createAttestedNativeAdapterProbe();

async function main(): Promise<void> {
  try {
    const report = process.argv.includes("--large-list")
      ? await runLargeListHostBenchmark({
          samples: focused ? 1 : 3,
          warmup: focused ? 0 : 1,
        })
      : process.argv.includes("--hit-test")
        ? runHitTestBenchmarks({
            samples: 3,
            warmup: focused ? 0 : 1,
          })
        : runTierABenchmarks({
            adapterProbe,
            samples: focused ? 1 : 3,
            warmup: focused ? 0 : 1,
          });
    process.stdout.write(`${JSON.stringify(report)}\n`);
  } catch (error: unknown) {
    const detail =
      error instanceof BenchmarkFailure
        ? `${error.code}: ${error.message}`
        : error instanceof Error
          ? error.message
          : "unknown benchmark failure";
    process.stderr.write(`${detail}\n`);
    process.exitCode = 1;
  }
}

void main();
