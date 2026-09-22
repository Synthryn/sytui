// Configure an attested private runtime root before the process-boundary module loads.
import * as privateRuntimeTestSetup from "../../sytui-extension-host/test/private-runtime-setup.ts";
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
  SYTUI_CORE_REVISION,
} from "@sytui/spec";

import {
  createSytuiExtensionAdapter,
  loadComponentRunnerHandle as loadComponentRunnerHandleResult,
  type SytuiAdapterResult,
  type SytuiExtensionAdapter,
  type SytuiExtensionAdapterOptions,
} from "../src/index.ts";
import { processBoundaryAvailability } from "../../sytui-extension-host/src/process-runner.ts";
import type {
  ComponentExecutionGate,
  ComponentExecutionGateResult,
} from "../../sytui-extension-host/src/index.ts";

void privateRuntimeTestSetup;

const RESOURCE_PROFILE = Object.freeze({
  profileId: "sytui.extension-test:0.1",
  revision: "0.1" as const,
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 1024 * 1024,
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
const CURRENT_PLATFORM = process.platform === "win32" ? "windows" : process.platform;
const PRODUCTION_PROCESS_BOUNDARY_AVAILABLE = processBoundaryAvailability().ok;

function manifest(overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return {
    manifestRevision: "0.1",
    packageId: "sytui.extension-test",
    artifactVersion: "1.0.0",
    artifactDigest: COMPONENT_MODULE_DIGEST,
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
    artifactBytes: COMPONENT_MODULE_BYTES.toString("base64"),
    artifactDigest: COMPONENT_MODULE_DIGEST,
    manifestDigest: canonicalManifestDigest(manifest()),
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

function canonicalManifestDigest(value: unknown): string {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) throw new Error("component manifest fixture is not canonical JSON");
  return sha256Text(serializeCanonicalJson(normalized.value));
}

function componentModuleArtifact(source = COMPONENT_MODULE_SOURCE): unknown {
  const bytes = Buffer.from(source);
  return trustedArtifact({
    artifactBytes: bytes.toString("base64"),
    artifactDigest: createHash("sha256").update(bytes).digest("hex"),
  });
}

function artifactForManifest(
  artifact: unknown,
  manifestOverrides: Readonly<Record<string, unknown>>,
): unknown {
  return {
    ...artifactRecord(artifact),
    manifestDigest: canonicalManifestDigest(manifest(manifestOverrides)),
  };
}

function artifactRecord(value: unknown): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) {
    throw new Error("component artifact fixture is not an object");
  }
  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function runtime(): Pick<SytuiExtensionAdapterOptions, "runner" | "executionGate"> {
  const artifact = trustedArtifact();
  return {
    runner: loadComponentRunnerHandle(artifact),
    executionGate: {
      run: async (_limitMicros, operation) => ({
        kind: "completed" as const,
        value: await operation(),
      }),
    },
  };
}

function loadComponentRunnerHandle(artifact: unknown): SytuiExtensionAdapterOptions["runner"] {
  const result = loadComponentRunnerHandleResult(artifact);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireAdapter(result: SytuiAdapterResult<SytuiExtensionAdapter>): SytuiExtensionAdapter {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

class StopAndForceDisposeDeadlineThenCompletionExecutionGate implements ComponentExecutionGate {
  readonly limits: number[] = [];
  #calls = 0;
  #forceDisposal: Promise<unknown> | null = null;

  readonly run = async (
    limitMicros: number,
    operation: () => Promise<unknown>,
  ): Promise<ComponentExecutionGateResult> => {
    this.limits.push(limitMicros);
    this.#calls += 1;
    if (this.#calls === 2 || this.#calls === 3) {
      const pending = operation();
      if (this.#calls === 3) this.#forceDisposal = pending;
      void pending.catch(() => undefined);
      return { kind: "deadline" };
    }
    return { kind: "completed", value: await operation() };
  };

  async waitForForceDisposal(): Promise<void> {
    const pending = this.#forceDisposal;
    if (pending === null) throw new Error("force disposal has not started");
    await pending;
  }
}

describe("public extension takeover adapter", () => {
  it.skipIf(!PRODUCTION_PROCESS_BOUNDARY_AVAILABLE)(
    "retries a public close after delayed process disposal completes",
    async () => {
      const source = [
        "export default () => ({",
        '  start: async () => ({ kind: "ready", memoryBytes: 1, imports: [] }),',
        '  turn: async () => ({ kind: "trap", trapCode: "unused" }),',
        "  stop: () => new Promise(() => undefined),",
        "  forceDispose: () => undefined,",
        "});",
        "",
      ].join("\n");
      const artifact = componentModuleArtifact(source);
      const digest = createHash("sha256").update(Buffer.from(source)).digest("hex");
      const manifestOverrides = {
        artifactDigest: digest,
        imports: [],
        capabilityRequests: [],
        provenanceDigest: "c".repeat(64),
      };
      const boundArtifact = artifactForManifest(artifact, manifestOverrides);
      const gate = new StopAndForceDisposeDeadlineThenCompletionExecutionGate();
      const adapter = requireAdapter(
        createSytuiExtensionAdapter({
          manifest: manifest(manifestOverrides),
          policy: policy({ trustedArtifact: boundArtifact }),
          runner: loadComponentRunnerHandle(boundArtifact),
          executionGate: gate,
        }),
      );

      expect((await adapter.start()).ok).toBe(true);
      const first = adapter.close();
      expect(adapter.close()).toBe(first);
      expect(await first).toMatchObject({
        ok: false,
        error: {
          code: "SYTUI_COMPONENT_RUNNER_DIED",
          message: "sytui extension close was refused",
          remedy: "retry component.close after the isolated runner acknowledges cleanup",
        },
      });
      await gate.waitForForceDisposal();

      const retry = adapter.close();
      expect(retry).not.toBe(first);
      expect(await retry).toEqual({
        ok: true,
        value: { alreadyClosed: false, cleanupFailed: true },
      });
      expect(adapter.close()).toBe(retry);
      expect(gate.limits).toEqual([500, 500, 500, 500]);
      expect(adapter.snapshot.phase).toBe("closed");
    },
  );

  it.skipIf(!PRODUCTION_PROCESS_BOUNDARY_AVAILABLE)(
    "loads a verified artifact through the exported host-owned loader",
    async () => {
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
    },
  );

  it.skipIf(PRODUCTION_PROCESS_BOUNDARY_AVAILABLE)(
    "refuses a valid artifact when the production process boundary is unavailable",
    () => {
      const result = createSytuiExtensionAdapter({
        manifest: manifest(),
        policy: policy(),
        ...runtime(),
      });

      expect(result).toMatchObject({
        ok: false,
        error: { code: "SYTUI_COMPONENT_IMPORT_DENIED", redacted: true },
      });
    },
  );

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
    const handle = loadComponentRunnerHandle(trustedArtifact());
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
    expect(callbacks).toBe(0);
  });

  it.skipIf(!PRODUCTION_PROCESS_BOUNDARY_AVAILABLE)(
    "serializes lifecycle ownership and refuses calls after close",
    async () => {
      const host = runtime();
      const result = createSytuiExtensionAdapter({
        manifest: manifest(),
        policy: policy(),
        ...host,
      });
      const adapter = requireAdapter(result);

      expect((await adapter.start()).ok).toBe(true);
      expect(adapter.snapshot.phase).toBe("running");
      expect((await adapter.close()).ok).toBe(true);
      expect(adapter.snapshot.phase).toBe("closed");
      const afterClose = await adapter.dispatch(
        serializeCanonicalJson({
          instanceId: "sytui.extension-test.instance",
          generation: "1",
          expectedRevision: null,
          payload: { command: "ignored" },
        }),
      );
      expect(afterClose).toMatchObject({
        ok: false,
        error: { code: "SYTUI_EXTENSION_ADAPTER_CLOSED", redacted: true },
      });
      expect((await adapter.close()).ok).toBe(true);
    },
  );

  it.skipIf(!PRODUCTION_PROCESS_BOUNDARY_AVAILABLE)(
    "closes on the caller-owned abort signal",
    async () => {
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
    },
  );
});
