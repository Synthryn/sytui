import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ComponentRunnerStartRequest } from "../src/contracts.ts";

const dependencies = vi.hoisted(() => ({
  ProcessLaunchError: class extends Error {},
  killLinuxProcessGroup: vi.fn<() => void>(),
  reserve: vi.fn<() => unknown>(),
  spawnProcess: vi.fn<() => unknown>(),
  trustedProcessBoundaryAvailability: vi.fn<() => unknown>(),
  verifyDarwinNodeWorkerProcessIdentity: vi.fn<() => boolean>(),
  verifyLinuxProcessCgroupMembership: vi.fn<() => void>(),
  verifyLinuxProcessNodeWorkerIdentity: vi.fn<() => boolean>(),
  verifyNodeWorkerProcessIdentity: vi.fn<() => boolean>(),
}));

vi.mock("../src/process-boundary.ts", () => ({
  trustedProcessBoundaryAvailability: dependencies.trustedProcessBoundaryAvailability,
  verifyLinuxProcessCgroupMembership: dependencies.verifyLinuxProcessCgroupMembership,
  verifyLinuxProcessNodeWorkerIdentity: dependencies.verifyLinuxProcessNodeWorkerIdentity,
}));
vi.mock("../src/process-launcher.ts", () => ({
  ProcessLaunchError: dependencies.ProcessLaunchError,
  killLinuxProcessGroup: dependencies.killLinuxProcessGroup,
  spawnProcess: dependencies.spawnProcess,
}));
vi.mock("../src/process-permission.ts", () => ({
  verifyDarwinNodeWorkerProcessIdentity: dependencies.verifyDarwinNodeWorkerProcessIdentity,
  verifyNodeWorkerProcessIdentity: dependencies.verifyNodeWorkerProcessIdentity,
}));
vi.mock("../src/resident-memory-monitor.ts", () => ({
  SHARED_RESIDENT_MEMORY_MONITOR: { reserve: dependencies.reserve },
  reserveResidentMemoryMonitor: dependencies.reserve,
}));

const { ProcessComponentRunner } = await import("../src/process-runner.ts");

class FakeChildProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly configuration = new PassThrough();
  readonly admission = new PassThrough();
  readonly stdio = [this.stdin, this.stdout, this.stderr, this.configuration, this.admission];
  readonly pid = 2_000_000_000;
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;

  kill(signal: NodeJS.Signals): boolean {
    this.killed = true;
    this.signalCode = signal;
    this.emit("close", null, signal);
    return true;
  }

  closeFromWorker(): void {
    this.exitCode = 1;
    this.emit("close", this.exitCode, null);
  }
}

function frame(bytes: readonly number[]): Uint8Array {
  const packet = new Uint8Array(bytes.length + 4);
  packet[0] = (bytes.length >>> 24) & 0xff;
  packet[1] = (bytes.length >>> 16) & 0xff;
  packet[2] = (bytes.length >>> 8) & 0xff;
  packet[3] = bytes.length & 0xff;
  for (let index = 0; index < bytes.length; index += 1) {
    packet[index + 4] = bytes[index] ?? 0;
  }
  return packet;
}

function messageFrame(value: unknown): Uint8Array {
  return frame([...new TextEncoder().encode(JSON.stringify(value))]);
}

function errorStack(value: unknown): string {
  if (typeof value !== "object" || value === null) return "";
  const descriptor = Object.getOwnPropertyDescriptor(value, "stack");
  if (typeof descriptor?.value === "string") return descriptor.value;
  return "";
}

function truncatedFrame(): Uint8Array {
  return Uint8Array.of(0, 0, 0, 2, 0xc3);
}

function runnerOptions(): {
  readonly allowedImports: readonly string[];
  readonly memoryBytes: number;
  readonly stackBytes: number;
  readonly messageBytes: number;
  readonly outputBytes: number;
} {
  return {
    allowedImports: [],
    memoryBytes: 64 * 1_048_576,
    stackBytes: 1 * 1_048_576,
    messageBytes: 4_096,
    outputBytes: 100_000,
  };
}

function startRequest(): ComponentRunnerStartRequest {
  return {
    worldRevision: "0.1",
    packageId: "example.component",
    installationId: "install.test",
    instanceId: "instance.test",
    generation: "1",
    imports: [],
    capabilities: [],
    capabilityScopes: [],
    budget: {
      memoryBytes: 64 * 1_048_576,
      stackBytes: 1 * 1_048_576,
      executionMicros: 1_000,
      hostCallMicros: 500,
      messageBytes: 4_096,
      sceneNodes: 8,
      sceneDepth: 8,
      pendingTasks: 2,
      eventsPerSecond: 8,
      outputBytes: 100_000,
    },
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function createRunner(child: FakeChildProcess): InstanceType<typeof ProcessComponentRunner> {
  dependencies.trustedProcessBoundaryAvailability.mockReturnValue({
    ok: true,
    boundary: { kind: "darwin-sandbox", accounting: "shared-ps" },
  });
  dependencies.verifyDarwinNodeWorkerProcessIdentity.mockReturnValue(true);
  dependencies.verifyNodeWorkerProcessIdentity.mockReturnValue(true);
  dependencies.reserve.mockReturnValue({
    attach: (): (() => void) => () => undefined,
    release: (): void => undefined,
  });
  dependencies.spawnProcess.mockReturnValue({
    process: child,
    nodeIdentity: {
      executable: "/usr/bin/node",
      version: "22.22.1",
      permissionFlag: "--permission",
    },
    cgroupPath: null,
    releaseCgroup: null,
    cleanupRoot: null,
    configurationStream: null,
    configurationReady: true,
    configurationFdOwner: null,
  });
  return new ProcessComponentRunner("trusted-artifact", runnerOptions());
}

describe("Component process runner protocol boundary", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  async function runMalformedFrame(malformedFrame: Uint8Array): Promise<FakeChildProcess> {
    const child = new FakeChildProcess();
    const runner = createRunner(child);
    const pendingStart = runner.start(startRequest());
    child.stdout.emit(
      "data",
      frame([
        0x7b, 0x22, 0x6b, 0x69, 0x6e, 0x64, 0x22, 0x3a, 0x22, 0x72, 0x65, 0x61, 0x64, 0x79, 0x22,
        0x7d,
      ]),
    );
    await flush();

    child.stdout.emit("data", malformedFrame);
    child.closeFromWorker();

    await expect(pendingStart).rejects.toThrow(/protocol violation|exited unexpectedly/u);
    await expect(
      runner.forceDispose({ instanceId: "instance.test", generation: "1", reason: "failure" }),
    ).resolves.toBeUndefined();
    return child;
  }

  async function runFailureResponse(
    response: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly child: FakeChildProcess; readonly failure: unknown }> {
    const child = new FakeChildProcess();
    const runner = createRunner(child);
    const pendingStart = runner.start(startRequest());
    child.stdout.emit("data", messageFrame({ kind: "ready" }));
    await flush();
    child.stdout.emit("data", messageFrame(response));
    const failure = await pendingStart.then(
      () => null,
      (cause: unknown) => cause,
    );
    await runner.forceDispose({
      instanceId: "instance.test",
      generation: "1",
      reason: "failure",
    });
    return { child, failure };
  }

  it("terminates a child after invalid UTF-8 stdout", async () => {
    const child = await runMalformedFrame(frame([0xff]));

    expect(child.killed).toBe(true);
  });

  it("preserves only allowlisted component error codes and operation context", async () => {
    const { failure } = await runFailureResponse({
      id: 1,
      ok: false,
      reason: "runner",
      diagnostic: { code: "TypeError", operation: "start" },
    });
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toHaveProperty("code", "TypeError");
    expect(failure).toHaveProperty("operation", "start");
    expect(failure).toHaveProperty(
      "message",
      "Component artifact runner failed during start (TypeError)",
    );
    expect(errorStack(failure)).not.toContain("API_KEY=");
  });

  it("rejects oversized component error codes without exposing them", async () => {
    const secretCode = `API_KEY=${"x".repeat(2_048)}`;
    const { child, failure } = await runFailureResponse({
      id: 1,
      ok: false,
      reason: "runner",
      diagnostic: { code: secretCode, operation: "start" },
    });
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toHaveProperty("message", "Component artifact process protocol violation");
    expect(errorStack(failure)).not.toContain(secretCode);
    expect(errorStack(failure).length).toBeLessThan(4_096);
    expect(child.killed).toBe(true);
  });

  it("keeps undiagnosed runner failures generic", async () => {
    const { failure } = await runFailureResponse({ id: 1, ok: false, reason: "runner" });
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toHaveProperty("message", "Component artifact runner failed");
  });

  it("terminates a child after truncated stdout", async () => {
    const child = await runMalformedFrame(truncatedFrame());

    expect(child.exitCode).toBe(1);
    expect(child.exitCode).toBe(1);
  });

  it("terminates a live child after stdout reaches EOF with a partial frame", async () => {
    const child = new FakeChildProcess();
    const runner = createRunner(child);
    const pendingStart = runner.start(startRequest());

    child.stdout.emit("data", truncatedFrame());
    child.stdout.emit("end");

    await expect(pendingStart).rejects.toThrow(/protocol violation/u);
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBe("SIGKILL");
    await expect(
      runner.forceDispose({ instanceId: "instance.test", generation: "1", reason: "failure" }),
    ).resolves.toBeUndefined();
  });

  it("terminates a live child after stdout closes with a partial frame", async () => {
    const child = new FakeChildProcess();
    const runner = createRunner(child);
    const pendingStart = runner.start(startRequest());

    child.stdout.emit("data", truncatedFrame());
    child.stdout.emit("close");

    await expect(pendingStart).rejects.toThrow(/protocol violation/u);
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBe("SIGKILL");
    await expect(
      runner.forceDispose({ instanceId: "instance.test", generation: "1", reason: "failure" }),
    ).resolves.toBeUndefined();
  });

  it("owns and terminates a child when monitor attachment throws after spawn", async () => {
    const child = new FakeChildProcess();
    dependencies.trustedProcessBoundaryAvailability.mockReturnValue({
      ok: true,
      boundary: { kind: "darwin-sandbox", accounting: "shared-ps" },
    });
    dependencies.verifyDarwinNodeWorkerProcessIdentity.mockReturnValue(true);
    let attachedPid: number | undefined;
    dependencies.reserve.mockReturnValue({
      attach: (pid: number): never => {
        attachedPid = pid;
        throw new Error("poisoned monitor attachment");
      },
      release: (): void => undefined,
    });
    dependencies.spawnProcess.mockReturnValue({
      process: child,
      nodeIdentity: {
        executable: "/usr/bin/node",
        version: "22.22.1",
        permissionFlag: "--permission",
      },
      cgroupPath: null,
      releaseCgroup: null,
      cleanupRoot: null,
      configurationStream: null,
      configurationReady: true,
      configurationFdOwner: null,
    });

    const runner = new ProcessComponentRunner("trusted-artifact", runnerOptions());
    await expect(runner.start(startRequest())).rejects.toThrow(/poisoned monitor attachment/u);
    expect(attachedPid).toBe(child.pid);
    expect(child.killed).toBe(true);
    await expect(
      runner.forceDispose({ instanceId: "instance.test", generation: "1", reason: "failure" }),
    ).resolves.toBeUndefined();
  });

  it("owns and terminates a child when monitor attachment throws a revoked proxy", async () => {
    const child = new FakeChildProcess();
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    dependencies.trustedProcessBoundaryAvailability.mockReturnValue({
      ok: true,
      boundary: { kind: "darwin-sandbox", accounting: "shared-ps" },
    });
    dependencies.verifyDarwinNodeWorkerProcessIdentity.mockReturnValue(true);
    dependencies.reserve.mockReturnValue({
      attach: (): never => {
        // oxlint-disable-next-line typescript/only-throw-error -- exercise a revoked thrown value.
        throw revoked.proxy;
      },
      release: (): void => undefined,
    });
    dependencies.spawnProcess.mockReturnValue({
      process: child,
      nodeIdentity: {
        executable: "/usr/bin/node",
        version: "22.22.1",
        permissionFlag: "--permission",
      },
      cgroupPath: null,
      releaseCgroup: null,
      cleanupRoot: null,
      configurationStream: null,
      configurationReady: true,
      configurationFdOwner: null,
    });

    const runner = new ProcessComponentRunner("trusted-artifact", runnerOptions());
    await expect(runner.start(startRequest())).rejects.toThrow(
      /Component artifact process failed during startup/u,
    );
    expect(child.killed).toBe(true);
    await expect(
      runner.forceDispose({ instanceId: "instance.test", generation: "1", reason: "failure" }),
    ).resolves.toBeUndefined();
  });

  it("owns and terminates a child when monitor attachment throws a non-error value", async () => {
    const child = new FakeChildProcess();
    dependencies.trustedProcessBoundaryAvailability.mockReturnValue({
      ok: true,
      boundary: { kind: "darwin-sandbox", accounting: "shared-ps" },
    });
    dependencies.verifyDarwinNodeWorkerProcessIdentity.mockReturnValue(true);
    dependencies.reserve.mockReturnValue({
      attach: (): never => {
        // oxlint-disable-next-line typescript/only-throw-error -- exercise arbitrary guest throws.
        throw "monitor attachment failed";
      },
      release: (): void => undefined,
    });
    dependencies.spawnProcess.mockReturnValue({
      process: child,
      nodeIdentity: {
        executable: "/usr/bin/node",
        version: "22.22.1",
        permissionFlag: "--permission",
      },
      cgroupPath: null,
      releaseCgroup: null,
      cleanupRoot: null,
      configurationStream: null,
      configurationReady: true,
      configurationFdOwner: null,
    });

    const runner = new ProcessComponentRunner("trusted-artifact", runnerOptions());
    await expect(runner.start(startRequest())).rejects.toThrow(
      /Component artifact process failed during startup/u,
    );
    expect(child.killed).toBe(true);
    await expect(
      runner.forceDispose({ instanceId: "instance.test", generation: "1", reason: "failure" }),
    ).resolves.toBeUndefined();
  });
});
