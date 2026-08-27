import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";

import {
  SYTUI_CORE_REVISION,
  isContractIdentifier,
  isSha256Digest,
  normalizeJsonValue,
} from "@sytui/spec";
import {
  componentFailure,
  componentSuccess,
  ComponentRunnerBoundaryError,
  MAX_COMPONENT_ARTIFACT_BYTES,
  type ComponentExecutionGate,
  type ComponentHostAdmissionOptions,
  type ComponentHostAdmission,
  type ComponentHostClock,
  type ComponentHostResult,
  type ComponentRunnerArtifact,
  type ComponentRunner,
  type ComponentRunnerHandle,
  type ComponentRunnerStartRequest,
  type ComponentRunnerStopRequest,
  type ComponentRunnerTurnRequest,
  createHostComponentRunnerHandle,
  type ComponentRunnerLoader,
  type ComponentStartReceipt,
  type ComponentCloseReceipt,
  type ComponentRestartReceipt,
  type ComponentTaskReceipt,
  type ComponentTurnReceipt,
  type ComponentSupervisorSnapshot,
} from "./contracts.ts";
import { admitComponentHost, trustedArtifactValue } from "./policy.ts";
import { SupervisedComponent } from "./supervised-component.ts";
import { boundedJsonFrame, encodedByteLength } from "./bounded-json.ts";
import { COMPONENT_WORKER_SOURCE } from "./worker-source.ts";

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

const RUNNER_LOADERS = new WeakMap<object, RunnerHandleRecord>();

/**
 * Load one verified artifact in a host-owned worker and return its opaque
 * supervisor handle. The artifact is the only executable input; callers
 * cannot provide a runner closure or alter the worker's loader binding.
 */
export function loadComponentRunnerHandle(artifactValue: unknown): ComponentRunnerHandle {
  const artifact = parseTrustedArtifact(artifactValue);
  if (
    artifact === undefined ||
    artifact === null ||
    artifact.artifactByteDigest !== artifact.artifactDigest
  ) {
    throw new TypeError("a verified Component artifact is required");
  }
  const handle = createHostComponentRunnerHandle();
  RUNNER_LOADERS.set(
    handle,
    Object.freeze({
      artifact,
      instantiate: (
        trustedArtifact: TrustedArtifact | undefined,
        options: RunnerInstantiationOptions,
      ): ComponentRunner => {
        if (trustedArtifact === undefined || !sameTrustedArtifact(artifact, trustedArtifact)) {
          throw new Error("the Component artifact changed before worker startup");
        }
        return new WorkerComponentRunner(trustedArtifact.artifactBytes, options);
      },
    }),
  );
  return handle;
}

/**
 * Create the opaque hand-off used by deterministic host fixtures.
 *
 * The binding is parsed and retained by the host, but the loader is not
 * called here or while admission is still being checked. The supervisor
 * invokes it only after the host-owned trusted artifact record and this
 * binding match byte-for-byte and identity-for-identity. This entrypoint is
 * intentionally omitted from the package index; a production loader must
 * create the handle inside the host-owned artifact loading boundary.
 */
export function createComponentRunnerHandleForTest(
  artifactValue: unknown,
  loader: ComponentRunnerLoader,
): ComponentRunnerHandle {
  if (typeof loader !== "function") {
    throw new TypeError("a Component runner loader must be a function");
  }
  const handle = createHostComponentRunnerHandle();
  const artifact = parseTrustedArtifact(artifactValue);
  RUNNER_LOADERS.set(
    handle,
    Object.freeze({
      artifact: artifact ?? null,
      instantiate: (
        trustedArtifact: TrustedArtifact | undefined,
        _options: RunnerInstantiationOptions,
      ): ComponentRunner => {
        if (trustedArtifact === undefined) {
          throw new Error("a trusted artifact is required for a production runner");
        }
        return loader(toRunnerArtifact(trustedArtifact));
      },
    }),
  );
  return handle;
}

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
const PUBLISHER_KEYS = Object.freeze(["name", "source"]);
const MAX_TRUSTED_IMPORTS = 32;
const MAX_TRUSTED_ARTIFACT_BASE64_LENGTH = 4 * Math.ceil(MAX_COMPONENT_ARTIFACT_BYTES / 3);

interface TrustedArtifact extends ComponentRunnerArtifact {
  readonly artifactByteDigest: string;
}

interface RunnerInstantiationOptions {
  readonly allowedImports: readonly string[];
  readonly memoryBytes: number;
  readonly stackBytes: number;
  readonly messageBytes: number;
  readonly outputBytes: number;
}

interface RunnerHandleRecord {
  readonly artifact: TrustedArtifact | null;
  readonly instantiate: (
    trustedArtifact: TrustedArtifact | undefined,
    options: RunnerInstantiationOptions,
  ) => ComponentRunner;
}

type WorkerOperation = "start" | "turn" | "stop";

interface WorkerRequest {
  readonly operation: WorkerOperation;
  readonly request: unknown;
}

interface PendingWorkerCall {
  readonly operation: WorkerOperation;
  readonly outputLimit: number;
  readonly resolve: (value: unknown) => void;
  readonly reject: (cause: Error) => void;
}

class WorkerComponentRunner implements ComponentRunner {
  readonly #worker: Worker;
  readonly #pending = new Map<number, PendingWorkerCall>();
  readonly #messageBytes: number;
  readonly #outputBytes: number;
  #nextRequestId = 1;
  #terminated = false;
  #terminationPromise: Promise<void> | null = null;

  constructor(artifactBytes: string, options: RunnerInstantiationOptions) {
    this.#messageBytes = options.messageBytes;
    this.#outputBytes = options.outputBytes;
    const workerOptions = {
      type: "module" as const,
      execArgv: ["--experimental-vm-modules", "--no-warnings"],
      resourceLimits: workerResourceLimits(options),
      workerData: {
        artifactBytes,
        allowedImports: options.allowedImports,
        messageBytes: options.messageBytes,
        outputBytes: options.outputBytes,
      },
    };
    this.#worker = new Worker(
      new URL(`data:text/javascript;charset=utf-8,${encodeURIComponent(COMPONENT_WORKER_SOURCE)}`),
      workerOptions,
    );
    this.#worker.on("message", (value: unknown) => this.#receive(value));
    this.#worker.on("error", (cause: Error) => this.#fail(cause));
    this.#worker.on("exit", (exitCode) => {
      if (!this.#terminated) {
        this.#fail(
          new Error(`Component artifact worker exited unexpectedly (${String(exitCode)})`),
        );
      }
    });
  }

  start(request: ComponentRunnerStartRequest): Promise<unknown> {
    return this.#call({ operation: "start", request });
  }

  turn(request: ComponentRunnerTurnRequest): Promise<unknown> {
    return this.#call({ operation: "turn", request });
  }

  async stop(request: ComponentRunnerStopRequest): Promise<void> {
    let callFailure: Error | undefined;
    try {
      await this.#call({ operation: "stop", request });
    } catch (cause: unknown) {
      callFailure = cause instanceof Error ? cause : new Error("Component stop failed");
    }
    await this.#terminate();
    if (callFailure !== undefined) throw callFailure;
  }

  forceDispose(_request: ComponentRunnerStopRequest): Promise<void> {
    return this.#terminate();
  }

  #call(request: Omit<WorkerRequest, "id">): Promise<unknown> {
    if (this.#terminated) return Promise.reject(new Error("Component artifact worker is closed"));
    const frame = boundedJsonFrame(request.request, this.#messageBytes);
    if (frame === null) {
      return Promise.reject(
        new ComponentRunnerBoundaryError("input-limit", request.operation, this.#messageBytes),
      );
    }
    const id = this.#nextRequestId;
    this.#nextRequestId += 1;
    return new Promise<unknown>((resolve, reject) => {
      this.#pending.set(id, {
        operation: request.operation,
        outputLimit: this.#outputBytes,
        resolve,
        reject,
      });
      try {
        this.#worker.postMessage({ id, operation: request.operation, requestFrame: frame }, []);
      } catch (cause: unknown) {
        this.#pending.delete(id);
        reject(cause instanceof Error ? cause : new Error("Component request failed"));
      }
    });
  }

  #receive(value: unknown): void {
    if (!isObject(value) || typeof value.id !== "number" || !Number.isSafeInteger(value.id)) {
      this.#protocolFailure();
      return;
    }
    const id = value.id;
    const pending = this.#pending.get(id);
    if (pending === undefined) {
      this.#protocolFailure();
      return;
    }
    if (typeof value.ok !== "boolean") {
      this.#protocolFailure();
      return;
    }
    this.#pending.delete(id);
    if (value.ok) {
      if (!hasExactKeys(value, ["frame", "id", "ok"]) || typeof value.frame !== "string") {
        pending.reject(new Error("Component artifact worker protocol violation"));
        this.#protocolFailure();
        return;
      }
      if (encodedByteLength(value.frame) > pending.outputLimit) {
        pending.reject(
          new ComponentRunnerBoundaryError("output-limit", pending.operation, pending.outputLimit),
        );
        this.#protocolFailure();
        return;
      }
      try {
        pending.resolve(JSON.parse(value.frame) as unknown);
      } catch {
        pending.reject(new Error("Component artifact worker protocol violation"));
        this.#protocolFailure();
      }
    } else {
      if (
        !hasExactKeys(value, ["id", "ok", "reason"]) ||
        (value.reason !== "output-limit" &&
          value.reason !== "protocol" &&
          value.reason !== "runner")
      ) {
        pending.reject(new Error("Component artifact worker protocol violation"));
        this.#protocolFailure();
        return;
      }
      pending.reject(
        value.reason === "output-limit"
          ? new ComponentRunnerBoundaryError("output-limit", pending.operation, pending.outputLimit)
          : new Error("Component artifact runner failed"),
      );
      if (value.reason === "protocol") this.#protocolFailure();
    }
  }

  #fail(_cause: Error): void {
    if (this.#terminated) return;
    this.#terminated = true;
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const call of pending) call.reject(new Error("Component artifact worker failed"));
    void this.#terminateWorker().catch(() => undefined);
  }

  async #terminate(): Promise<void> {
    this.#terminated = true;
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const call of pending) call.reject(new Error("Component artifact worker is closed"));
    await this.#terminateWorker();
  }

  #protocolFailure(): void {
    this.#fail(new Error("Component artifact worker protocol violation"));
  }

  #terminateWorker(): Promise<void> {
    if (this.#terminationPromise !== null) return this.#terminationPromise;
    this.#terminationPromise = this.#worker.terminate().then((exitCode) => {
      if (!Number.isSafeInteger(exitCode)) {
        throw new Error("Component artifact worker termination was not observed");
      }
      return undefined;
    });
    return this.#terminationPromise;
  }
}

const BYTES_PER_MEGABYTE = 1_048_576;
const MIN_WORKER_OLD_GENERATION_MB = 16;
const MAX_WORKER_RESOURCE_MB = 4096;

function workerResourceLimits(options: RunnerInstantiationOptions): {
  readonly maxOldGenerationSizeMb: number;
  readonly maxYoungGenerationSizeMb: number;
  readonly stackSizeMb: number;
} {
  return Object.freeze({
    maxOldGenerationSizeMb: profileMegabytes(options.memoryBytes, MIN_WORKER_OLD_GENERATION_MB),
    maxYoungGenerationSizeMb: profileMegabytes(Math.ceil(options.memoryBytes / 4), 1),
    stackSizeMb: profileMegabytes(options.stackBytes, 1),
  });
}

function profileMegabytes(bytes: number, minimum: number): number {
  return Math.min(MAX_WORKER_RESOURCE_MB, Math.max(minimum, Math.ceil(bytes / BYTES_PER_MEGABYTE)));
}

export function createComponentSupervisor(
  manifest: unknown,
  policy: unknown,
  runner: ComponentRunnerHandle,
  executionGate: ComponentExecutionGate,
  options: ComponentHostAdmissionOptions = {},
): ComponentHostResult<ComponentSupervisor> {
  return createSupervisor(
    manifest,
    policy,
    resolveRunnerHandle(runner),
    executionGate,
    options,
    true,
  );
}

/**
 * Private deterministic fixture entrypoint. It is intentionally not exported
 * from the package index, so object runners cannot be used by public callers.
 */
export function createComponentSupervisorForTest(
  manifest: unknown,
  policy: unknown,
  runner: ComponentRunner,
  executionGate: ComponentExecutionGate,
  options: ComponentHostAdmissionOptions = {},
): ComponentHostResult<ComponentSupervisor> {
  return createSupervisor(
    manifest,
    policy,
    { artifact: null, instantiate: (): ComponentRunner => runner },
    executionGate,
    options,
    false,
  );
}

function createSupervisor(
  manifest: unknown,
  policy: unknown,
  runnerHandle: RunnerHandleRecord | null,
  executionGate: ComponentExecutionGate,
  options: ComponentHostAdmissionOptions,
  requireTrustedArtifact: boolean,
): ComponentHostResult<ComponentSupervisor> {
  const admission = admitComponentHost(manifest, policy, options);
  if (!admission.ok) return admission;
  if (runnerHandle === null) {
    return componentFailure(
      "SYTUI_COMPONENT_IMPORT_DENIED",
      "security-refusal",
      "component.admit",
      ["an opaque Component runner handle from a trusted loader"],
      ["raw runner object or factory"],
      "load the Component through a trusted artifact loader before startup",
      { instanceId: admission.value.manifest.instanceId },
      "never",
    );
  }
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
  if (requireTrustedArtifact && trustedArtifact === undefined) {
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
  if (
    requireTrustedArtifact &&
    (trustedArtifact === undefined ||
      runnerHandle.artifact === null ||
      !sameTrustedArtifact(runnerHandle.artifact, trustedArtifact))
  ) {
    return trustFailure(
      admission.value.manifest,
      "the runner handle bound to the exact admitted artifact bytes and identity",
      "runner handle artifact mismatch",
    );
  }
  let isolatedRunner: ComponentRunner;
  try {
    const profile = admission.value.manifest.resourceProfile;
    isolatedRunner = runnerHandle.instantiate(trustedArtifact, {
      allowedImports: admission.value.grant.imports,
      memoryBytes: profile.memoryBytes,
      stackBytes: profile.stackBytes,
      messageBytes: profile.messageBytes,
      outputBytes: profile.outputBytes,
    });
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
  return componentSuccess(
    new SupervisedComponent(admission.value, isolatedRunner, executionGate, clock),
  );
}

function resolveRunnerHandle(runner: ComponentRunnerHandle): RunnerHandleRecord | null {
  if (!isObject(runner)) return null;
  return RUNNER_LOADERS.get(runner) ?? null;
}

function parseTrustedArtifact(value: unknown): TrustedArtifact | null | undefined {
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
  const artifactData = artifactBytes === null ? null : decodeArtifactBytes(artifactBytes);
  if (
    artifactBytes === null ||
    artifactData === null ||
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
  const artifactByteDigest = createHash("sha256").update(artifactData).digest("hex");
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
    artifactByteDigest,
  });
}

function verifyTrustedArtifact(
  manifest: ComponentHostAdmission["manifest"],
  artifact: TrustedArtifact,
  currentPlatform: string,
): ComponentHostResult<null> {
  if (
    artifact.artifactByteDigest !== artifact.artifactDigest ||
    manifest.artifactDigest !== artifact.artifactDigest
  ) {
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

function sameTrustedArtifact(left: TrustedArtifact, right: TrustedArtifact): boolean {
  return (
    left.artifactBytes === right.artifactBytes &&
    left.artifactDigest === right.artifactDigest &&
    left.artifactByteDigest === right.artifactByteDigest &&
    left.semanticHash === right.semanticHash &&
    left.contractId === right.contractId &&
    left.contractRevision === right.contractRevision &&
    left.platform === right.platform &&
    left.provenanceDigest === right.provenanceDigest &&
    left.publisher.name === right.publisher.name &&
    left.publisher.source === right.publisher.source &&
    sameStringList(left.imports, right.imports)
  );
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function toRunnerArtifact(artifact: TrustedArtifact): ComponentRunnerArtifact {
  return Object.freeze({
    artifactBytes: artifact.artifactBytes,
    artifactDigest: artifact.artifactDigest,
    semanticHash: artifact.semanticHash,
    contractId: artifact.contractId,
    contractRevision: artifact.contractRevision,
    platform: artifact.platform,
    provenanceDigest: artifact.provenanceDigest,
    publisher: artifact.publisher,
    imports: artifact.imports,
  });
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

function decodeArtifactBytes(value: string): Buffer | null {
  if (
    value.length === 0 ||
    value.length > MAX_TRUSTED_ARTIFACT_BASE64_LENGTH ||
    value.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)
  ) {
    return null;
  }
  try {
    const bytes = Buffer.from(value, "base64");
    return bytes.length > 0 &&
      bytes.length <= MAX_COMPONENT_ARTIFACT_BYTES &&
      bytes.toString("base64") === value
      ? bytes
      : null;
  } catch {
    return null;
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
