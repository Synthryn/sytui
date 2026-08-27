import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { SYTUI_CORE_REVISION } from "@sytui/spec";
import { createComponentRunnerHandleForTest } from "../../sytui-extension-host/src/supervisor.ts";

import {
  createSytuiExtensionAdapter,
  loadComponentRunnerHandle,
  type SytuiAdapterResult,
  type SytuiExtensionAdapter,
  type SytuiExtensionAdapterOptions,
} from "../src/index.ts";

const RESOURCE_PROFILE = Object.freeze({
  profileId: "sytui.extension-test:0.1",
  revision: "0.1" as const,
  memoryBytes: 4096,
  stackBytes: 1024,
  executionMicros: 1000,
  hostCallMicros: 500,
  messageBytes: 4096,
  sceneNodes: 8,
  sceneDepth: 8,
  pendingTasks: 2,
  eventsPerSecond: 8,
  outputBytes: 100_000,
  terminalOperations: 0,
  writeBoundaries: 0,
  persistentStateBytes: 0,
  restartsPerMinute: 2,
});

const TRUSTED_ARTIFACT_BYTES = Buffer.from("trusted extension fixture");
const TRUSTED_ARTIFACT_DIGEST = createHash("sha256").update(TRUSTED_ARTIFACT_BYTES).digest("hex");
const CURRENT_PLATFORM = process.platform === "win32" ? "windows" : process.platform;

function manifest(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return {
    manifestRevision: "0.1",
    packageId: "sytui.extension-test",
    artifactVersion: "1.0.0",
    artifactDigest: TRUSTED_ARTIFACT_DIGEST,
    contractId: "sytui.core",
    contractRevision: SYTUI_CORE_REVISION,
    semanticHash: "b".repeat(64),
    extensionApi: ">=0.4 <0.5",
    contributionId: "sytui.extension-test.surface",
    installationId: "sytui.extension-test.install",
    instanceId: "sytui.extension-test.instance",
    displayName: "SyTUI extension test",
    extensionClass: "component",
    imports: [],
    capabilityRequests: [],
    resourceProfile: RESOURCE_PROFILE,
    stateSchemaRevision: "0",
    platforms: ["universal"],
    licenseExpression: "MIT",
    publisher: { name: "SyTUI test", source: "https://example.test/sytui" },
    provenanceDigest: "c".repeat(64),
    ...overrides,
  };
}

function policy(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return {
    importAllowlist: [],
    supportedCapabilities: [],
    applicationCapabilities: [],
    userCapabilities: [],
    resourceLimits: RESOURCE_PROFILE,
    extensionApiVersion: "0.4",
    trustedArtifact: trustedArtifact(),
    ...overrides,
  };
}

function trustedArtifact(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return {
    artifactBytes: TRUSTED_ARTIFACT_BYTES.toString("base64"),
    artifactDigest: TRUSTED_ARTIFACT_DIGEST,
    semanticHash: "b".repeat(64),
    contractId: "sytui.core",
    contractRevision: SYTUI_CORE_REVISION,
    platform: CURRENT_PLATFORM,
    provenanceDigest: "c".repeat(64),
    publisher: { name: "SyTUI test", source: "https://example.test/sytui" },
    imports: [],
    ...overrides,
  };
}

const COMPONENT_MODULE_SOURCE = [
  "export default function createComponentRunner() {",
  "  return {",
  '    start: async () => ({ kind: "ready", memoryBytes: 1, imports: [] }),',
  '    turn: async () => ({ kind: "trap", trapCode: "unused" }),',
  "    stop: async () => undefined,",
  "    forceDispose: () => undefined,",
  "  };",
  "}",
  "",
].join("\n");
const COMPONENT_MODULE_BYTES = Buffer.from(COMPONENT_MODULE_SOURCE);
const COMPONENT_MODULE_DIGEST = createHash("sha256").update(COMPONENT_MODULE_BYTES).digest("hex");

function componentModuleArtifact(): unknown {
  return trustedArtifact({
    artifactBytes: COMPONENT_MODULE_BYTES.toString("base64"),
    artifactDigest: COMPONENT_MODULE_DIGEST,
  });
}

function runtime(): Pick<SytuiExtensionAdapterOptions, "runner" | "executionGate"> & {
  readonly starts: number;
  readonly loadedArtifacts: unknown[];
} {
  let starts = 0;
  const loadedArtifacts: unknown[] = [];
  const runner = {
    start: async () => {
      starts += 1;
      return Promise.resolve({ kind: "ready", memoryBytes: 1, imports: [] });
    },
    turn: () => Promise.resolve({ kind: "trap", trapCode: "unused" }),
    stop: () => Promise.resolve(undefined),
    forceDispose: () => undefined,
  };
  return {
    get starts(): number {
      return starts;
    },
    loadedArtifacts,
    runner: createComponentRunnerHandleForTest(trustedArtifact(), (artifact) => {
      loadedArtifacts.push(artifact);
      return runner;
    }),
    executionGate: {
      run: async (_limitMicros, operation) => ({
        kind: "completed" as const,
        value: await operation(),
      }),
    },
  };
}

function requireAdapter(result: SytuiAdapterResult<SytuiExtensionAdapter>): SytuiExtensionAdapter {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("public extension takeover adapter", () => {
  it("loads a verified artifact through the exported host-owned loader", async () => {
    const artifact = componentModuleArtifact();
    const result = createSytuiExtensionAdapter({
      manifest: manifest({ artifactDigest: COMPONENT_MODULE_DIGEST }),
      policy: policy({ trustedArtifact: artifact }),
      runner: loadComponentRunnerHandle(artifact),
      executionGate: {
        run: async (_limitMicros, operation) => ({
          kind: "completed" as const,
          value: await operation(),
        }),
      },
    });
    const adapter = requireAdapter(result);

    expect((await adapter.start()).ok).toBe(true);
    expect(await adapter.close()).toMatchObject({
      ok: true,
      value: { alreadyClosed: false, cleanupFailed: false },
    });
  });

  it("refuses malformed admission before starting an extension", () => {
    const host = runtime();
    const result = createSytuiExtensionAdapter({
      manifest: null,
      policy: null,
      ...host,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_COMPONENT_INVALID_INPUT", redacted: true },
    });
    expect(host.starts).toBe(0);
  });

  it("refuses incompatible APIs and unavailable required capabilities", () => {
    const incompatible = createSytuiExtensionAdapter({
      manifest: manifest({ extensionApi: ">=0.5 <0.6" }),
      policy: policy(),
      ...runtime(),
    });
    expect(incompatible).toMatchObject({
      ok: false,
      error: { code: "SYTUI_COMPONENT_API_UNSUPPORTED", redacted: true },
    });

    const unavailable = createSytuiExtensionAdapter({
      manifest: manifest({
        capabilityRequests: [{ capability: "task.timer", required: true, scope: "instance" }],
      }),
      policy: policy(),
      ...runtime(),
    });
    expect(unavailable).toMatchObject({
      ok: false,
      error: { code: "SYTUI_COMPONENT_CAPABILITY_DENIED", redacted: true },
    });
  });

  it("passes an opaque handle to host admission before loading its runner", () => {
    let loaderCalls = 0;
    const handle = createComponentRunnerHandleForTest(trustedArtifact(), () => {
      loaderCalls += 1;
      return {
        start: () => Promise.resolve({ kind: "ready", memoryBytes: 1, imports: [] }),
        turn: () => Promise.resolve({ kind: "trap", trapCode: "unused" }),
        stop: () => Promise.resolve(undefined),
        forceDispose: () => undefined,
      };
    });
    const result = createSytuiExtensionAdapter({
      manifest: manifest({ extensionApi: ">=0.5 <0.6" }),
      policy: policy(),
      runner: handle,
      executionGate: runtime().executionGate,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_COMPONENT_API_UNSUPPORTED", redacted: true },
    });
    expect(loaderCalls).toBe(0);
  });

  it("refuses a raw runner object before any extension callback can run", () => {
    const host = runtime();
    let callbacks = 0;
    const rawRunner = {
      start: () => {
        callbacks += 1;
        return Promise.reject(new Error("must not start"));
      },
      turn: () => {
        callbacks += 1;
        return Promise.resolve({ kind: "trap", trapCode: "unused" });
      },
      stop: () => {
        callbacks += 1;
        return Promise.resolve(undefined);
      },
      forceDispose: () => {
        callbacks += 1;
      },
    };
    const result = createSytuiExtensionAdapter({
      manifest: manifest(),
      policy: policy(),
      // Deliberately violate the public type to exercise the runtime trust boundary.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      runner: rawRunner as unknown as SytuiExtensionAdapterOptions["runner"],
      executionGate: host.executionGate,
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_EXTENSION_ADAPTER_INPUT_INVALID", redacted: true },
    });
    expect(host.starts).toBe(0);
    expect(callbacks).toBe(0);
  });

  it("serializes lifecycle ownership and refuses calls after close", async () => {
    const host = runtime();
    const result = createSytuiExtensionAdapter({
      manifest: manifest(),
      policy: policy(),
      ...host,
    });
    const adapter = requireAdapter(result);

    expect((await adapter.start()).ok).toBe(true);
    expect(host.starts).toBe(1);
    expect(host.loadedArtifacts).toEqual([trustedArtifact()]);
    expect((await adapter.close()).ok).toBe(true);
    expect(adapter.snapshot.phase).toBe("closed");
    const afterClose = await adapter.dispatch({
      instanceId: "sytui.extension-test.instance",
      generation: "1",
      expectedRevision: null,
      payload: { command: "ignored" },
    });
    expect(afterClose).toMatchObject({
      ok: false,
      error: { code: "SYTUI_EXTENSION_ADAPTER_CLOSED", redacted: true },
    });
    expect((await adapter.close()).ok).toBe(true);
  });

  it("closes on the caller-owned abort signal", async () => {
    const controller = new AbortController();
    const result = createSytuiExtensionAdapter({
      manifest: manifest(),
      policy: policy(),
      signal: controller.signal,
      ...runtime(),
    });
    const adapter = requireAdapter(result);

    controller.abort();
    await adapter.close();
    expect(adapter.snapshot.phase).toBe("closed");
  });
});
