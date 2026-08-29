import { describe, expect, it, vi } from "vitest";
import {
  resolveNativeArtifactPath,
  type NativeLoaderOptions,
  type NativeSessionHandle,
} from "@sytui/host-node";

import { runNativeW00, runNativeW07 } from "../src/benchmarks-native-workloads.ts";
import { NativeComponentRenderer } from "../src/component-renderer-native.ts";
import { createNativeTestHarness } from "../src/native-harness.ts";

type SessionOptions = NativeLoaderOptions;
type HostNodeModule = Readonly<Record<string, unknown>> & {
  readonly createNativeSession: (options?: SessionOptions) => NativeSessionHandle;
};

const { sessionOptions } = vi.hoisted(() => ({
  sessionOptions: [] as SessionOptions[],
}));

vi.mock("@sytui/host-node", async () => {
  const actual = await vi.importActual<HostNodeModule>("@sytui/host-node");
  return {
    ...actual,
    createNativeSession: vi.fn<(options?: SessionOptions) => NativeSessionHandle>(
      (options = {}) => {
        sessionOptions.push(options);
        if (options.headless !== true) {
          throw new Error("testing and benchmark sessions must be headless");
        }
        return actual.createNativeSession({
          ...options,
          runtime: "node",
          runtimeVersion: "22.23.2",
        });
      },
    ),
  };
});

function restoreOwnDescriptor(
  output: typeof process.stdout,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor === undefined) Reflect.deleteProperty(output, "isTTY");
  else Object.defineProperty(output, "isTTY", descriptor);
}

describe("SyTUI testing native session boundaries", () => {
  it("keeps helper-owned sessions headless when output is a PTY", () => {
    sessionOptions.length = 0;
    const output = process.stdout;
    const originalDescriptor = Object.getOwnPropertyDescriptor(output, "isTTY");
    Object.defineProperty(output, "isTTY", { configurable: true, value: true });
    try {
      const artifactPath = resolveNativeArtifactPath(undefined, {
        runtime: "node",
        runtimeVersion: "22.23.2",
      });
      const harness = createNativeTestHarness({ artifactPath });
      harness.dispose();

      const renderer = new NativeComponentRenderer(1n);
      renderer.dispose();

      runNativeW00(() => 0);
      runNativeW07(() => 0);

      expect(sessionOptions).toEqual([
        { artifactPath, headless: true },
        { headless: true },
        { headless: true },
        { headless: true },
        { headless: true },
      ]);
    } finally {
      restoreOwnDescriptor(output, originalDescriptor);
    }
  }, 120_000);
});
