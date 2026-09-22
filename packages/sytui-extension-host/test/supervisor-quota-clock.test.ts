import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import { createHash } from "node:crypto";
import { performance as monotonicPerformance } from "node:perf_hooks";
import {
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
  SYTUI_CORE_REVISION,
} from "@sytui/spec";
import { describe, expect, it, vi } from "vitest";

import {
  createComponentSupervisor,
  loadComponentRunnerHandle,
  type ComponentHostError,
  type ComponentHostResult,
  type ComponentSupervisor,
} from "../src/index.ts";
import { processBoundaryAvailability } from "../src/process-runner.ts";
import { DeterministicExecutionGate } from "./fixtures/hostile-component.ts";

const sceneCase = canonicalValues.cases.find((entry) => entry.schemaId === "SceneSnapshot");
if (sceneCase === undefined) throw new Error("canonical SceneSnapshot fixture is missing");
const BASE_SCENE: unknown = sceneCase.value;
const PROCESS_MEMORY_BYTES = 64 * 1024 * 1024;
const PROCESS_STACK_BYTES = 1024 * 1024;
const PRODUCTION_PROCESS_BOUNDARY_AVAILABLE = processBoundaryAvailability().ok;

describe("production supervisor quota clock", () => {
  it.skipIf(!PRODUCTION_PROCESS_BOUNDARY_AVAILABLE)(
    "expires event and restart quotas when only epoch time is injected",
    async () => {
      let runtimeNow = 0;
      const clock = vi.spyOn(monotonicPerformance, "now").mockImplementation(() => runtimeNow);
      let host: ComponentSupervisor | undefined;
      try {
        const source = [
          `const scene = ${JSON.stringify(BASE_SCENE)};`,
          "let revision = 0;",
          "export default function createComponentRunner() {",
          "  return {",
          '    start: async () => ({ kind: "ready", memoryBytes: 1, imports: [] }),',
          "    turn: async (request) => {",
          '      if (request.payload.command === "trap") return { kind: "trap", trapCode: "guest.quota" };',
          "      revision += 1;",
          "      return {",
          '        kind: "completed", instanceId: request.instanceId, generation: request.generation,',
          "        scene: { ...scene, baseRevision: revision === 1 ? null : String(revision - 1), revision: String(revision) },",
          "        tasks: [], diagnostics: [],",
          "        usage: { memoryBytes: 1, executionMicros: 1, hostCallMicros: 1, events: 1 },",
          "      };",
          "    },",
          "    stop: async () => undefined,",
          "    forceDispose: () => undefined,",
          "  };",
          "}",
          "",
        ].join("\n");
        const bytes = Buffer.from(source);
        const profile = {
          profileId: "component.test:0.1",
          revision: "0.1",
          memoryBytes: PROCESS_MEMORY_BYTES,
          stackBytes: PROCESS_STACK_BYTES,
          executionMicros: 1_000,
          hostCallMicros: 500,
          messageBytes: 4_096,
          sceneNodes: 8,
          sceneDepth: 8,
          pendingTasks: 2,
          eventsPerSecond: 1,
          outputBytes: 100_000,
          terminalOperations: 0,
          writeBoundaries: 0,
          persistentStateBytes: 0,
          restartsPerMinute: 1,
        };
        const manifest = {
          manifestRevision: "0.1",
          packageId: "example.component",
          artifactVersion: "1.0.0",
          artifactDigest: createHash("sha256").update(bytes).digest("hex"),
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
          provenanceDigest: "c".repeat(64),
        };
        const artifact = {
          artifactBytes: bytes.toString("base64"),
          artifactDigest: manifest.artifactDigest,
          manifestDigest: canonicalDigest(manifest),
          semanticHash: manifest.semanticHash,
          contractId: manifest.contractId,
          contractRevision: manifest.contractRevision,
          platform: currentPlatformIdentifier(),
          provenanceDigest: manifest.provenanceDigest,
          publisher: manifest.publisher,
          imports: [],
        };
        const policy = {
          importAllowlist: [],
          supportedCapabilities: [],
          applicationCapabilities: [],
          userCapabilities: [],
          resourceLimits: profile,
          trustedArtifact: artifact,
        };
        host = requireSuccess(
          createComponentSupervisor(
            manifest,
            policy,
            requireSuccess(loadComponentRunnerHandle(artifact)),
            new DeterministicExecutionGate(),
            { nowEpochMs: Date.parse("2025-01-01T00:00:00.000Z") },
          ),
        );

        requireSuccess(await host.start());
        requireSuccess(await host.dispatch(dispatchInput(host)));
        runtimeNow += 1_000;
        requireSuccess(await host.dispatch(dispatchInput(host)));

        expect(
          requireFailure(await host.dispatch(dispatchInput(host, { command: "trap" }))).code,
        ).toBe("SYTUI_COMPONENT_TRAP");
        expect(requireSuccess(await host.restart())).toMatchObject({
          generation: "2",
          restartAttempts: 1,
        });
        expect(
          requireFailure(await host.dispatch(dispatchInput(host, { command: "trap" }))).code,
        ).toBe("SYTUI_COMPONENT_TRAP");
        runtimeNow += 60_000;
        expect(requireSuccess(await host.restart())).toMatchObject({
          generation: "3",
          restartAttempts: 2,
        });
      } finally {
        try {
          await host?.close();
        } finally {
          clock.mockRestore();
        }
      }
    },
  );
});

function dispatchInput(host: ComponentSupervisor, payload: unknown = {}): string {
  const normalized = normalizeJsonValue({
    instanceId: host.snapshot.instanceId,
    generation: host.snapshot.generation,
    expectedRevision: host.snapshot.committedRevision,
    payload,
  });
  if (!normalized.ok) throw new Error("component dispatch fixture is not canonical JSON");
  return serializeCanonicalJson(normalized.value);
}

function canonicalDigest(value: unknown): string {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) throw new Error("component manifest fixture is not canonical JSON");
  return sha256Text(serializeCanonicalJson(normalized.value));
}

function currentPlatformIdentifier(): string {
  return process.platform === "win32" ? "windows" : process.platform;
}

function requireSuccess<Value>(result: ComponentHostResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected Component failure: ${result.error.code}`);
  return result.value;
}

function requireFailure(result: ComponentHostResult<unknown>): ComponentHostError {
  if (result.ok) throw new Error("expected Component failure");
  return result.error;
}
