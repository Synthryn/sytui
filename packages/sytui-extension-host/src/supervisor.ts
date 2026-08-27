import { createHash } from "node:crypto";

import {
  SYTUI_CORE_REVISION,
  isContractIdentifier,
  isSha256Digest,
  normalizeJsonValue,
  type JsonValue,
} from "@sytui/spec";
import {
  componentFailure,
  componentSuccess,
  type ComponentExecutionGate,
  type ComponentHostAdmissionOptions,
  type ComponentHostAdmission,
  type ComponentHostClock,
  type ComponentHostResult,
  type ComponentRunner,
  type ComponentStartReceipt,
  type ComponentCloseReceipt,
  type ComponentRestartReceipt,
  type ComponentTaskReceipt,
  type ComponentTurnReceipt,
  type ComponentSupervisorSnapshot,
} from "./contracts.ts";
import { admitComponentHost, trustedArtifactValue } from "./policy.ts";
import { SupervisedComponent } from "./supervised-component.ts";

const SYSTEM_CLOCK: ComponentHostClock = Object.freeze({ now: (): number => Date.now() });

export interface ComponentSupervisor {
  readonly snapshot: ComponentSupervisorSnapshot;
  start(): Promise<ComponentHostResult<ComponentStartReceipt>>;
  dispatch(value: unknown): Promise<ComponentHostResult<ComponentTurnReceipt>>;
  completeTask(value: unknown): ComponentHostResult<ComponentTaskReceipt>;
  cancelTask(value: unknown): ComponentHostResult<ComponentTaskReceipt>;
  restart(): Promise<ComponentHostResult<ComponentRestartReceipt>>;
  close(): Promise<ComponentHostResult<ComponentCloseReceipt>>;
}

/**
 * A factory is the production-safe hand-off: admission completes before the
 * isolated runner is instantiated. The object form remains solely for the
 * package's private deterministic test host.
 */
type ComponentRunnerFactory = () => ComponentRunner;

const TRUSTED_ARTIFACT_KEYS = Object.freeze([
  "artifactBytes",
  "artifactDigest",
  "semanticHash",
  "contractId",
  "contractRevision",
  "platform",
  "provenanceDigest",
  "publisher",
  "imports",
]);
const RUNNER_IDENTITY_KEYS = Object.freeze([
  "artifactDigest",
  "semanticHash",
  "contractId",
  "contractRevision",
  "platform",
  "provenanceDigest",
  "publisher",
  "imports",
]);
const PUBLISHER_KEYS = Object.freeze(["name", "source"]);
const MAX_TRUSTED_IMPORTS = 32;

interface TrustedArtifact {
  readonly artifactBytes: string;
  readonly artifactDigest: string;
  readonly semanticHash: string;
  readonly contractId: "sytui.core";
  readonly contractRevision: typeof SYTUI_CORE_REVISION;
  readonly platform: string;
  readonly provenanceDigest: string;
  readonly publisher: Readonly<{ readonly name: string; readonly source: string }>;
  readonly imports: readonly string[];
}

export function createComponentSupervisor(
  manifest: unknown,
  policy: unknown,
  runner: ComponentRunner | ComponentRunnerFactory,
  executionGate: ComponentExecutionGate,
  options: ComponentHostAdmissionOptions = {},
): ComponentHostResult<ComponentSupervisor> {
  const admission = admitComponentHost(manifest, policy, options);
  if (!admission.ok) return admission;
  const currentPlatform = currentPlatformIdentifier();
  if (
    !admission.value.manifest.platforms.includes("universal") &&
    !admission.value.manifest.platforms.includes(currentPlatform)
  ) {
    return trustFailure(
      admission.value.manifest,
      `a Component published for current platform ${currentPlatform} or universal`,
      admission.value.manifest.platforms.join(","),
    );
  }
  const trustedArtifact = parseTrustedArtifact(trustedArtifactValue(admission.value.policy));
  if (trustedArtifact === null) {
    return componentFailure(
      "SYTUI_COMPONENT_IMPORT_DENIED",
      "security-refusal",
      "component.admit",
      ["a closed trusted artifact record"],
      ["malformed trusted artifact record"],
      "restore the trusted artifact record before startup",
      { instanceId: admission.value.manifest.instanceId },
      "never",
    );
  }
  if (trustedArtifact !== undefined) {
    const trust = verifyTrustedArtifact(admission.value.manifest, trustedArtifact, currentPlatform);
    if (!trust.ok) return trust;
  }
  const clock = options.clock ?? {
    now: (): number => options.nowEpochMs ?? SYSTEM_CLOCK.now(),
  };
  if (typeof runner === "function" && trustedArtifact === undefined) {
    return componentFailure(
      "SYTUI_COMPONENT_IMPORT_DENIED",
      "security-refusal",
      "component.admit",
      ["a trusted artifact record before production runner instantiation"],
      ["missing trusted artifact record"],
      "load the Component through a trusted artifact loader before startup",
      { instanceId: admission.value.manifest.instanceId },
      "never",
    );
  }
  let isolatedRunner: ComponentRunner;
  try {
    isolatedRunner = typeof runner === "function" ? runner() : runner;
  } catch {
    return componentFailure(
      "SYTUI_COMPONENT_RUNNER_DIED",
      "host-failure",
      "component.admit",
      ["a runner created after successful admission"],
      ["runner creation failed"],
      "discard the failed runner and retry with a verified Component artifact",
      { instanceId: admission.value.manifest.instanceId },
      "never",
    );
  }
  if (trustedArtifact !== undefined) {
    const identity = verifyComponentRunnerIdentity(
      admission.value.manifest,
      trustedArtifact,
      isolatedRunner,
    );
    if (!identity.ok) return identity;
  }
  return componentSuccess(
    new SupervisedComponent(admission.value, isolatedRunner, executionGate, clock),
  );
}

function parseTrustedArtifact(value: JsonValue | undefined): TrustedArtifact | null | undefined {
  if (value === undefined) return undefined;
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok || !isObject(normalized.value)) return null;
  const object = normalized.value;
  if (!hasExactKeys(object, TRUSTED_ARTIFACT_KEYS)) return null;
  const artifactBytes = readString(object, "artifactBytes");
  const artifactDigest = readString(object, "artifactDigest");
  const semanticHash = readString(object, "semanticHash");
  const contractId = readString(object, "contractId");
  const contractRevision = readString(object, "contractRevision");
  const platform = readString(object, "platform");
  const provenanceDigest = readString(object, "provenanceDigest");
  const publisher = parsePublisher(object["publisher"]);
  const imports = parseImports(object["imports"]);
  if (
    artifactBytes === null ||
    !isBase64(artifactBytes) ||
    artifactDigest === null ||
    !isSha256Digest(artifactDigest) ||
    semanticHash === null ||
    !isSha256Digest(semanticHash) ||
    contractId !== "sytui.core" ||
    contractRevision === null ||
    contractRevision !== SYTUI_CORE_REVISION ||
    platform === null ||
    !isContractIdentifier(platform) ||
    provenanceDigest === null ||
    !isSha256Digest(provenanceDigest) ||
    publisher === null ||
    imports === null
  ) {
    return null;
  }
  return Object.freeze({
    artifactBytes,
    artifactDigest,
    semanticHash,
    contractId: "sytui.core",
    contractRevision,
    platform,
    provenanceDigest,
    publisher,
    imports,
  });
}

function verifyTrustedArtifact(
  manifest: ComponentHostAdmission["manifest"],
  artifact: TrustedArtifact,
  currentPlatform: string,
): ComponentHostResult<null> {
  let digest: string;
  try {
    digest = createHash("sha256")
      .update(Buffer.from(artifact.artifactBytes, "base64"))
      .digest("hex");
  } catch {
    return trustFailure(manifest, "decodable trusted artifact bytes", "invalid artifact bytes");
  }
  if (digest !== artifact.artifactDigest || manifest.artifactDigest !== artifact.artifactDigest) {
    return trustFailure(
      manifest,
      "manifest, trusted artifact, and artifact bytes with one SHA-256 digest",
      "artifact digest mismatch",
    );
  }
  if (
    manifest.semanticHash !== artifact.semanticHash ||
    manifest.contractId !== artifact.contractId ||
    manifest.contractRevision !== artifact.contractRevision ||
    artifact.platform !== currentPlatform ||
    manifest.provenanceDigest !== artifact.provenanceDigest ||
    manifest.publisher.name !== artifact.publisher.name ||
    manifest.publisher.source !== artifact.publisher.source ||
    !sameStringSet(manifest.imports, artifact.imports)
  ) {
    return trustFailure(
      manifest,
      "manifest identity, current platform, provenance, publisher, and imports matching the trusted artifact",
      "trusted artifact identity mismatch",
    );
  }
  return componentSuccess(null);
}

function currentPlatformIdentifier(): string {
  if (process.platform === "win32") return "windows";
  return process.platform;
}

function trustFailure(
  manifest: ComponentHostAdmission["manifest"],
  expected: string,
  received: string,
): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_IMPORT_DENIED",
    "security-refusal",
    "component.admit",
    [expected],
    [received],
    "discard the artifact and select one trusted for this SyTUI host",
    { instanceId: manifest.instanceId },
    "never",
  );
}

function verifyComponentRunnerIdentity(
  manifest: ComponentHostAdmission["manifest"],
  artifact: TrustedArtifact | undefined,
  runner: unknown,
): ComponentHostResult<null> {
  if (artifact === undefined) {
    return componentFailure(
      "SYTUI_COMPONENT_IMPORT_DENIED",
      "security-refusal",
      "component.admit",
      ["a trusted artifact record before production runner instantiation"],
      ["missing trusted artifact record"],
      "load the Component through a trusted artifact loader before startup",
      { instanceId: manifest.instanceId },
      "never",
    );
  }
  const object = asObject(runner);
  let imports: readonly string[] | null = null;
  let identity: RunnerIdentity | null = null;
  try {
    imports = object === null ? null : parseImports(object["imports"]);
    identity = object === null ? null : parseRunnerIdentity(object["identity"]);
  } catch {
    imports = null;
    identity = null;
  }
  if (imports === null || identity === null || !sameStringSet(imports, artifact.imports)) {
    return componentFailure(
      "SYTUI_COMPONENT_IMPORT_DENIED",
      "security-refusal",
      "component.start",
      ["runner identity and imports matching the trusted artifact"],
      ["runner identity or imports mismatch"],
      "discard the runner and load a verified Component artifact",
      { instanceId: manifest.instanceId },
      "never",
      "failed",
    );
  }
  if (
    identity.artifactDigest !== artifact.artifactDigest ||
    identity.semanticHash !== artifact.semanticHash ||
    identity.contractId !== artifact.contractId ||
    identity.contractRevision !== artifact.contractRevision ||
    identity.platform !== artifact.platform ||
    identity.provenanceDigest !== artifact.provenanceDigest ||
    identity.publisher.name !== artifact.publisher.name ||
    identity.publisher.source !== artifact.publisher.source ||
    !sameStringSet(identity.imports, artifact.imports)
  ) {
    return componentFailure(
      "SYTUI_COMPONENT_IMPORT_DENIED",
      "security-refusal",
      "component.start",
      [
        "runner identity, provenance, publisher, platform, and imports matching the trusted artifact",
      ],
      ["runner identity mismatch"],
      "discard the runner and load a verified Component artifact",
      { instanceId: manifest.instanceId },
      "never",
      "failed",
    );
  }
  return componentSuccess(null);
}

interface RunnerIdentity {
  readonly artifactDigest: string;
  readonly semanticHash: string;
  readonly contractId: string;
  readonly contractRevision: string;
  readonly platform: string;
  readonly provenanceDigest: string;
  readonly publisher: Readonly<{ readonly name: string; readonly source: string }>;
  readonly imports: readonly string[];
}

function parseRunnerIdentity(value: unknown): RunnerIdentity | null {
  const object = asObject(value);
  if (object === null || !hasExactKeys(object, RUNNER_IDENTITY_KEYS)) return null;
  const artifactDigest = readString(object, "artifactDigest");
  const semanticHash = readString(object, "semanticHash");
  const contractId = readString(object, "contractId");
  const contractRevision = readString(object, "contractRevision");
  const platform = readString(object, "platform");
  const provenanceDigest = readString(object, "provenanceDigest");
  const publisher = parsePublisher(object["publisher"]);
  const imports = parseImports(object["imports"]);
  if (
    artifactDigest === null ||
    !isSha256Digest(artifactDigest) ||
    semanticHash === null ||
    !isSha256Digest(semanticHash) ||
    contractId !== "sytui.core" ||
    contractRevision === null ||
    contractRevision !== SYTUI_CORE_REVISION ||
    platform === null ||
    !isContractIdentifier(platform) ||
    provenanceDigest === null ||
    !isSha256Digest(provenanceDigest) ||
    publisher === null ||
    imports === null
  ) {
    return null;
  }
  return Object.freeze({
    artifactDigest,
    semanticHash,
    contractId,
    contractRevision,
    platform,
    provenanceDigest,
    publisher,
    imports,
  });
}

function parseImports(value: unknown): readonly string[] | null {
  if (!Array.isArray(value) || value.length > MAX_TRUSTED_IMPORTS) return null;
  const imports: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !isImport(entry) || imports.includes(entry)) return null;
    imports.push(entry);
  }
  return Object.freeze(imports);
}

function parsePublisher(
  value: unknown,
): Readonly<{ readonly name: string; readonly source: string }> | null {
  const object = asObject(value);
  const name = object === null ? null : readString(object, "name");
  const source = object === null ? null : readString(object, "source");
  return object !== null &&
    hasExactKeys(object, PUBLISHER_KEYS) &&
    name !== null &&
    source !== null &&
    name.length > 0 &&
    name.length <= 256 &&
    source.length > 0 &&
    source.length <= 256 &&
    source.startsWith("https://")
    ? Object.freeze({ name, source })
    : null;
}

function isImport(value: string): boolean {
  return (
    value === "sytui:diagnostics/write" ||
    value === "sytui:task/timer" ||
    /^sytui:application\/[a-z][a-z0-9.-]{0,63}\/(?:command|snapshot)$/u.test(value)
  );
}

function isBase64(value: string): boolean {
  if (value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)) {
    return false;
  }
  try {
    const bytes = Buffer.from(value, "base64");
    return bytes.length > 0 && bytes.toString("base64") === value;
  } catch {
    return false;
  }
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asObject(value: unknown): Readonly<Record<string, unknown>> | null {
  return isObject(value) ? value : null;
}

function readString(object: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = object[key];
  return typeof value === "string" ? value : null;
}

function hasExactKeys(
  object: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(object);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(object, key));
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value) => right.includes(value));
}
