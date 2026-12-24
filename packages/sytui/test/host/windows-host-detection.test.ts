import type * as NodeOs from "node:os";
import { release } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNodeTerminalApp } from "../../src/host/index.ts";
import type * as NativeLoader from "../../src/host/native-loader.ts";
import type * as Native from "../../src/host/native.ts";
import { createNativeSession } from "../../src/host/native.ts";
import { withDefaultNativeSession } from "../../src/native-public-bridge.ts";
import { stubSession } from "./native-scheduler-support.ts";
import { FactoryInput, FactoryOutput, factoryOptions } from "./terminal-factory-support.ts";

vi.mock("node:os", async (load) => ({
  ...(await load<typeof NodeOs>()),
  release: vi.fn<() => string>(),
}));
// The input parser is native code; keep this machine's module while the platform is faked.
vi.mock("../../src/host/native-loader.ts", async (load) => {
  const real = await load<typeof NativeLoader>();
  const binding = real.loadNativeBinding();
  return { ...real, loadNativeBinding: () => binding };
});
vi.mock("../../src/host/native.ts", async (load) => ({
  ...(await load<typeof Native>()),
  createNativeSession: vi.fn<typeof createNativeSession>(),
}));

const platform: PropertyDescriptor = {
  ...Object.getOwnPropertyDescriptor(process, "platform"),
};
const stdinTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");

function restore(target: object, key: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor === undefined) Reflect.deleteProperty(target, key);
  else Object.defineProperty(target, key, descriptor);
}

describe("Windows host detection", () => {
  beforeEach(() => {
    vi.stubEnv("TERM", "");
    Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    Object.defineProperty(process, "platform", platform);
    restore(process.stdin, "isTTY", stdinTTY);
    restore(process.stdout, "isTTY", stdoutTTY);
  });

  it("takes the ConPTY adapter from the host's Windows build when the caller names none", () => {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    vi.mocked(release).mockReturnValue("10.0.26100");

    const runtime = createNodeTerminalApp({
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "win32",
        rawModeAvailable: true,
      },
      remote: false,
    });

    expect(runtime.selection.kind).toBe("conpty");
  });

  it("keeps the default native session when the caller passes a conptyBuild", () => {
    const { session } = stubSession({ headless: false });
    vi.mocked(createNativeSession).mockReturnValue(session);

    const advanced = withDefaultNativeSession({
      environment: { conptyBuild: { major: 10, minor: 0, build: 17_763 } },
    });

    expect(advanced?.nativeSession).toBeTypeOf("function");
  });
});
