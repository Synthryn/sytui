import { normalizeJsonValue, serializeCanonicalJson, SYTUI_CORE_REVISION } from "@sytui/spec";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import type { ComponentHostResult, ComponentSupervisor } from "../src/index.ts";
import { createComponentSupervisorForTest } from "./fixtures/supervisor.ts";
import {
  DeferredComponentRunner,
  DeterministicExecutionGate,
  HostileComponentRunner,
} from "./fixtures/hostile-component.ts";
import { dispatchTextByteLength, preflightDispatchFrame } from "../src/protocol.ts";

function resourceProfile(messageBytes: number): Readonly<Record<string, unknown>> {
  return {
    profileId: "component.test:0.1",
    revision: "0.1",
    memoryBytes: 64 * 1024 * 1024,
    stackBytes: 1024 * 1024,
    executionMicros: 1000,
    hostCallMicros: 500,
    messageBytes,
    sceneNodes: 8,
    sceneDepth: 8,
    pendingTasks: 2,
    eventsPerSecond: 8,
    outputBytes: 100_000,
    terminalOperations: 0,
    writeBoundaries: 0,
    persistentStateBytes: 0,
    restartsPerMinute: 2,
  };
}

function createHost(
  runner: DeferredComponentRunner | HostileComponentRunner,
  messageBytes = 4096,
): ComponentSupervisor {
  const profile = resourceProfile(messageBytes);
  const result = createComponentSupervisorForTest(
    {
      manifestRevision: "0.1",
      packageId: "example.component",
      artifactVersion: "1.0.0",
      artifactDigest: "a".repeat(64),
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
      semanticHash: "b".repeat(64),
      extensionApi: ">=0.4 <0.5",
      contributionId: "example.surface",
      installationId: "install.test",
      instanceId: "instance.test",
      displayName: "Example component",
      extensionClass: "component",
      imports: [],
      capabilityRequests: [],
      resourceProfile: profile,
      stateSchemaRevision: "0",
      platforms: ["universal"],
      licenseExpression: "MIT",
      publisher: { name: "Example", source: "https://example.test/sytui" },
      provenanceDigest: null,
    },
    {
      importAllowlist: [],
      supportedCapabilities: [],
      applicationCapabilities: [],
      userCapabilities: [],
      resourceLimits: profile,
    },
    runner,
    new DeterministicExecutionGate(),
  );
  if (!result.ok) throw new Error(`expected test supervisor: ${result.error.code}`);
  return result.value;
}

function requireFailure<Value>(
  result: ComponentHostResult<Value>,
): Extract<ComponentHostResult<Value>, { readonly ok: false }> {
  if (result.ok) throw new Error("expected Component failure");
  return result;
}

function requireSuccess<Value>(result: ComponentHostResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected Component failure: ${result.error.code}`);
  return result.value;
}

function requirePropertyDescriptor(
  value: PropertyDescriptor | undefined,
  message: string,
): PropertyDescriptor {
  if (value === undefined || typeof value.value !== "function") throw new Error(message);
  return value;
}

function countUtf8WithPoisonedCall(value: string, limit: number): number | null {
  const descriptor = requirePropertyDescriptor(
    Object.getOwnPropertyDescriptor(Function.prototype, "call"),
    "expected Function.prototype.call data property",
  );
  // Deliberately poison a language intrinsic to verify byte counting uses captured primordials.
  // oxlint-disable-next-line no-extend-native
  Object.defineProperty(Function.prototype, "call", {
    ...descriptor,
    value: () => {
      throw new Error("poisoned Function.prototype.call");
    },
  });
  try {
    return dispatchTextByteLength(value, limit);
  } finally {
    // oxlint-disable-next-line no-extend-native
    Object.defineProperty(Function.prototype, "call", descriptor);
  }
}

function dispatchWithPoisonedFinally<Value>(operation: () => Value): {
  readonly result: Value;
  readonly calls: number;
} {
  const descriptor = requirePropertyDescriptor(
    Object.getOwnPropertyDescriptor(Promise.prototype, "finally"),
    "expected Promise.prototype.finally data property",
  );
  let calls = 0;
  // Deliberately suppress Promise.finally callbacks to verify accounting does not depend on them.
  // oxlint-disable-next-line no-extend-native
  void Object.defineProperty(Promise.prototype, "finally", {
    ...descriptor,
    value: function <Result>(this: Promise<Result>): Promise<Result> {
      calls += 1;
      return this;
    },
  });
  try {
    return { result: operation(), calls };
  } finally {
    // oxlint-disable-next-line no-extend-native
    void Object.defineProperty(Promise.prototype, "finally", descriptor);
  }
}

function dispatchInput(
  host: ComponentSupervisor,
  payload: unknown = { command: "refresh" },
): string {
  const normalized = normalizeJsonValue({
    instanceId: host.snapshot.instanceId,
    generation: host.snapshot.generation,
    expectedRevision: host.snapshot.committedRevision,
    payload,
  });
  if (!normalized.ok) throw new Error("dispatch fixture is not valid JSON");
  return serializeCanonicalJson(normalized.value);
}

async function flushLifecycle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function startDeferredHost(
  host: ComponentSupervisor,
  runner: DeferredComponentRunner,
): Promise<void> {
  const starting = host.start();
  await flushLifecycle();
  runner.resolveStart();
  requireSuccess(await starting);
}

describe("Component dispatch admission", () => {
  it("rejects object dispatch without inspecting proxy keys", () => {
    let ownKeysCalls = 0;
    const input = new Proxy(
      {},
      {
        ownKeys() {
          ownKeysCalls += 1;
          throw new Error("dispatch input must not be traversed");
        },
      },
    );
    const result = preflightDispatchFrame(input, 4096, 0, 0, {});

    expect(requireFailure(result)).toMatchObject({
      error: {
        code: "SYTUI_COMPONENT_INVALID_INPUT",
        class: "invalid-input",
        operation: "component.turn",
        received: ["non-string dispatch input"],
      },
    });
    expect(ownKeysCalls).toBe(0);
  });

  it("counts UTF-8 bytes without depending on Function.prototype.call", () => {
    expect(countUtf8WithPoisonedCall("漢".repeat(10), 30)).toBe(30);
  });

  it("preflights multibyte frame size before parsing or running", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner, 128);
    requireSuccess(await host.start());
    const input = `{"payload":"${"漢".repeat(50)}`;
    expect(input.length).toBeLessThan(128);
    expect(Buffer.byteLength(input, "utf8")).toBeGreaterThan(128);

    expect(requireFailure(await host.dispatch(input))).toMatchObject({
      error: {
        code: "SYTUI_COMPONENT_RESOURCE_LIMIT",
        class: "resource-limit",
        operation: "component.turn",
        terminalOutcome: "rejected",
      },
    });
    expect(runner.turns).toHaveLength(0);
    expect(host.snapshot.phase).toBe("running");
  });

  it("preflights UTF-8 size under a constrained child heap", () => {
    const protocolUrl = new URL("../src/protocol.ts", import.meta.url).href;
    const script = [
      `const { preflightDispatchFrame } = await import(${JSON.stringify(protocolUrl)});`,
      "const limit = 1_048_576;",
      "const input = String.fromCharCode(0x6f22).repeat(349_526);",
      "const result = preflightDispatchFrame(input, limit, 0, 0, {});",
      'if (input.length > limit || result.ok || result.error.code !== "SYTUI_COMPONENT_RESOURCE_LIMIT") process.exit(2);',
      'process.stdout.write("resource-limit\\n");',
    ].join("\n");
    const child = spawnSync(
      process.execPath,
      ["--max-old-space-size=32", "--import", "tsx", "--input-type=module", "-e", script],
      { cwd: process.cwd(), encoding: "utf8", maxBuffer: 4096, timeout: 10_000 },
    );

    expect(child.error).toBeUndefined();
    expect(child.status).toBe(0);
    expect(child.stdout.trim()).toBe("resource-limit");
  });

  it("requires strict canonical JSON and rejects malformed input", async () => {
    const runner = new HostileComponentRunner();
    const host = createHost(runner);
    requireSuccess(await host.start());
    const canonical = dispatchInput(host);

    expect(requireFailure(await host.dispatch(` ${canonical}`)).error.code).toBe(
      "SYTUI_COMPONENT_PROTOCOL_VIOLATION",
    );
    expect(requireFailure(await host.dispatch(canonical.slice(0, -1))).error.code).toBe(
      "SYTUI_COMPONENT_INVALID_INPUT",
    );
    expect(runner.turns).toHaveLength(0);
  });

  it("bounds total pending bytes and releases them after a failed turn", async () => {
    const runner = new DeferredComponentRunner();
    const host = createHost(runner, 256);
    await startDeferredHost(host, runner);
    const input = dispatchInput(host, "x".repeat(80));
    const inputBytes = Buffer.byteLength(input, "utf8");
    expect(inputBytes).toBeLessThanOrEqual(256);
    expect(inputBytes * 2).toBeGreaterThan(256);

    const first = host.dispatch(input);
    await flushLifecycle();
    expect(runner.turns).toHaveLength(1);
    expect(requireFailure(await host.dispatch(input))).toMatchObject({
      error: {
        code: "SYTUI_COMPONENT_RESOURCE_LIMIT",
        class: "resource-limit",
        operation: "component.turn",
        received: ["pendingFrameBytes exceeds the configured limit"],
      },
    });
    runner.resolveTurn({ kind: "trap", trapCode: "guest.test" });
    expect(requireFailure(await first).error.code).toBe("SYTUI_COMPONENT_TRAP");
    expect(requireFailure(await host.dispatch(input)).error.code).toBe(
      "SYTUI_COMPONENT_INVALID_STATE",
    );
    requireSuccess(await host.close());
  });

  it("releases dispatch reservations without Promise.prototype.finally", async () => {
    const runner = new DeferredComponentRunner();
    const host = createHost(runner);
    await startDeferredHost(host, runner);
    const input = dispatchInput(host);
    const poisoned = dispatchWithPoisonedFinally(() => host.dispatch(input));
    await flushLifecycle();
    expect(runner.turns).toHaveLength(1);
    runner.resolveTurn({ kind: "trap", trapCode: "guest.finally" });
    expect(requireFailure(await poisoned.result).error.code).toBe("SYTUI_COMPONENT_TRAP");
    expect(poisoned.calls).toBe(0);

    const afterFirstTurn = Array.from({ length: 16 }, () => host.dispatch(input));
    expect(requireFailure(await host.dispatch(input)).error.code).toBe(
      "SYTUI_COMPONENT_RESOURCE_LIMIT",
    );
    for (const result of await Promise.all(afterFirstTurn)) {
      expect(requireFailure(result).error.code).toBe("SYTUI_COMPONENT_INVALID_STATE");
    }
    requireSuccess(await host.close());
  });

  it("bounds pending frame count and releases canceled frames on close", async () => {
    const runner = new DeferredComponentRunner();
    const host = createHost(runner);
    await startDeferredHost(host, runner);
    const input = dispatchInput(host);
    const pending = Array.from({ length: 16 }, () => host.dispatch(input));
    await flushLifecycle();
    expect(runner.turns).toHaveLength(1);
    expect(requireFailure(await host.dispatch(input))).toMatchObject({
      error: {
        code: "SYTUI_COMPONENT_RESOURCE_LIMIT",
        class: "resource-limit",
        operation: "component.turn",
        received: ["pendingFrames exceeds the configured limit"],
      },
    });

    const closing = host.close();
    runner.resolveTurn({ kind: "trap", trapCode: "guest.close" });
    for (const result of await Promise.all(pending)) {
      expect(requireFailure(result).error.code).toBe("SYTUI_COMPONENT_CANCELLED");
    }
    requireSuccess(await closing);
    expect(requireFailure(await host.dispatch(input)).error.code).toBe("SYTUI_COMPONENT_CLOSED");
  });
});
