import { describe, expect, it, vi } from "vitest";
import {
  resolveNativeArtifactPath,
  type NativeBinding,
  type NativeLoaderOptions,
  type NativeSessionHandle,
} from "@sytui/host-node";

import { NativeComponentRenderer } from "../src/component-renderer-native.ts";
import { createNativeTestHarness } from "../src/native-harness.ts";

type SessionOptions = NativeLoaderOptions;
type HostNodeModule = Readonly<Record<string, unknown>> & {
  readonly createNativeSession: (options?: SessionOptions) => NativeSessionHandle;
  readonly loadNativeBinding: (options?: SessionOptions) => NativeBinding;
};

const { sessionOptions } = vi.hoisted(() => ({
  sessionOptions: [] as SessionOptions[],
}));

vi.mock("@sytui/host-node", async () => {
  const actual = await vi.importActual<HostNodeModule>("@sytui/host-node");
  return {
    ...actual,
    loadNativeBinding: vi.fn<(options?: SessionOptions) => NativeBinding>((options = {}) =>
      actual.loadNativeBinding({
        ...options,
        runtime: "node",
        runtimeVersion: "22.23.2",
      }),
    ),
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
  property: "isTTY" | "write",
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor === undefined) Reflect.deleteProperty(output, property);
  else Object.defineProperty(output, property, descriptor);
}

function captureOutput(
  output: typeof process.stdout,
  writes: string[],
): PropertyDescriptor | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(output, "write");
  Object.defineProperty(output, "write", {
    configurable: true,
    value: (...args: readonly unknown[]): boolean => {
      const chunk = args[0];
      if (typeof chunk === "string") writes.push(chunk);
      else if (chunk instanceof Uint8Array) writes.push(new TextDecoder().decode(chunk));
      return true;
    },
    writable: true,
  });
  return descriptor;
}

describe("SyTUI testing native session boundaries", () => {
  it("keeps helper-owned sessions headless when output is a PTY", async () => {
    sessionOptions.length = 0;
    const output = process.stdout;
    const originalDescriptor = Object.getOwnPropertyDescriptor(output, "isTTY");
    const writes: string[] = [];
    const originalWriteDescriptor = captureOutput(output, writes);
    const originalArgv = process.argv;
    const originalExitCode = process.exitCode;
    Object.defineProperty(output, "isTTY", { configurable: true, value: true });
    process.argv = [...originalArgv, "--focused"];
    try {
      const artifactPath = resolveNativeArtifactPath(undefined, {
        runtime: "node",
        runtimeVersion: "22.23.2",
      });
      const harness = createNativeTestHarness({ artifactPath });
      harness.dispose();

      const renderer = new NativeComponentRenderer(1n);
      renderer.dispose();

      await import("../../../benchmarks/run.ts");

      expect(sessionOptions[0]).toEqual({ artifactPath, headless: true });
      expect(sessionOptions.length).toBeGreaterThan(5);
      expect(sessionOptions.every((options) => options.headless === true)).toBe(true);
      const captured = writes.join("");
      expect(captured).toContain('"measurements"');
      expect(captured).not.toContain("\u001b");
    } finally {
      process.argv = originalArgv;
      process.exitCode = originalExitCode;
      restoreOwnDescriptor(output, "isTTY", originalDescriptor);
      restoreOwnDescriptor(output, "write", originalWriteDescriptor);
    }
  }, 120_000);
});
