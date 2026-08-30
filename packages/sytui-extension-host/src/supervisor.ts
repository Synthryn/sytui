import { SYTUI_CORE_REVISION, isContractIdentifier, isSha256Digest } from "@sytui/spec";
import {
  componentFailure,
  componentSuccess,
  MAX_COMPONENT_ARTIFACT_BYTES,
  type ComponentExecutionGate,
  type ComponentHostAdmissionOptions,
  type ComponentHostAdmission,
  type ComponentHostClock,
  type ComponentHostResult,
  type ComponentRunnerArtifact,
  type ComponentRunner,
  type ComponentStartReceipt,
  type ComponentCloseReceipt,
  type ComponentRestartReceipt,
  type ComponentTaskReceipt,
  type ComponentTurnReceipt,
  type ComponentSupervisorSnapshot,
} from "./contracts.ts";
import { admitComponentHost, admissionOptionsValue, trustedArtifactValue } from "./policy.ts";
import {
  SUPERVISED_COMPONENT_CANCEL_TASK,
  SUPERVISED_COMPONENT_CLOSE,
  SUPERVISED_COMPONENT_COMPLETE_TASK,
  SUPERVISED_COMPONENT_DISPATCH,
  SUPERVISED_COMPONENT_RESTART,
  SUPERVISED_COMPONENT_START,
  SupervisedComponent,
} from "./supervised-component.ts";
import {
  bindProcessComponentRunner,
  ProcessComponentRunner,
  processResourceProfileViolation,
  type ProcessRunnerOptions,
} from "./process-runner.ts";
import { trustedProcessBoundaryAvailability } from "./process-boundary.ts";
import { copyRunnerStringList } from "./runner-input.ts";
import {
  detachJsonValue,
  hasExactDataKeys,
  immutableArray,
  immutableRecord,
  isDetachedArray,
  type JsonPreflightLimits,
} from "./detached-record.ts";
import { decodeCanonicalBase64, sha256Hex } from "./trusted-bytes.ts";
import { SUPERVISED_COMPONENT_SNAPSHOT } from "./supervisor-base.ts";
import { canonicalManifestDigest } from "./canonical-manifest.ts";
import { captureExecutionGate, createComponentExecutionGate } from "./execution-gate.ts";

const SYSTEM_CLOCK: ComponentHostClock = { now: (): number => Date.now() };
const REFLECT_APPLY = Reflect.apply;
const STRING_CHAR_CODE_AT = String.prototype["charCodeAt"];
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_DEFINE_PROPERTY = Object.defineProperty;
const OBJECT_PREVENT_EXTENSIONS = Object.preventExtensions;
const OBJECT_SET_PROTOTYPE_OF = Object.setPrototypeOf;

type CapturedSupervisedComponentMethod =
  | SupervisedComponent["start"]
  | SupervisedComponent["dispatch"]
  | SupervisedComponent["completeTask"]
  | SupervisedComponent["cancelTask"]
  | SupervisedComponent["restart"]
  | SupervisedComponent["close"];

type SupervisedComponentSnapshotGetter = typeof SUPERVISED_COMPONENT_SNAPSHOT;

const COMPONENT_RUNNER_HANDLE_TOKEN = {};
let readRunnerHandleBinding: (candidate: ComponentRunnerHandle) => RunnerHandleRecord | null = () =>
  null;

/**
 * Opaque hand-off from a trusted extension loader to the supervised host.
 *
 * The host only accepts handles created inside its loader boundary; raw runner
 * objects never form a public admission path. The constructor token remains
 * private to this host module, so callers cannot mint a bound handle or supply
 * an executable loader closure.
 */
export class ComponentRunnerHandle {
  readonly #binding: RunnerHandleRecord;

  constructor(token: typeof COMPONENT_RUNNER_HANDLE_TOKEN, binding: RunnerHandleRecord) {
    if (token !== COMPONENT_RUNNER_HANDLE_TOKEN) {
      throw new TypeError("Component runner handles are created by the host");
    }
    this.#binding = binding;
  }

  static {
    readRunnerHandleBinding = (candidate: ComponentRunnerHandle): RunnerHandleRecord | null => {
      try {
        return candidate.#binding;
      } catch {
        return null;
      }
    };
  }
}

export interface ComponentSupervisor {
  readonly snapshot: ComponentSupervisorSnapshot;
  start(): Promise<ComponentHostResult<ComponentStartReceipt>>;
  dispatch(value: unknown): Promise<ComponentHostResult<ComponentTurnReceipt>>;
  completeTask(value: unknown): ComponentHostResult<ComponentTaskReceipt>;
  cancelTask(value: unknown): ComponentHostResult<ComponentTaskReceipt>;
  restart(): Promise<ComponentHostResult<ComponentRestartReceipt>>;
  close(): Promise<ComponentHostResult<ComponentCloseReceipt>>;
}

function applyCaptured(
  target: SupervisedComponent["start"],
  component: SupervisedComponent,
  argumentsList: readonly [],
): ReturnType<SupervisedComponent["start"]>;
function applyCaptured(
  target: SupervisedComponent["dispatch"],
  component: SupervisedComponent,
  argumentsList: readonly [unknown],
): ReturnType<SupervisedComponent["dispatch"]>;
function applyCaptured(
  target: SupervisedComponent["completeTask"],
  component: SupervisedComponent,
  argumentsList: readonly [unknown],
): ReturnType<SupervisedComponent["completeTask"]>;
function applyCaptured(
  target: SupervisedComponent["cancelTask"],
  component: SupervisedComponent,
  argumentsList: readonly [unknown],
): ReturnType<SupervisedComponent["cancelTask"]>;
function applyCaptured(
  target: SupervisedComponent["restart"],
  component: SupervisedComponent,
  argumentsList: readonly [],
): ReturnType<SupervisedComponent["restart"]>;
function applyCaptured(
  target: SupervisedComponent["close"],
  component: SupervisedComponent,
  argumentsList: readonly [],
): ReturnType<SupervisedComponent["close"]>;
function applyCaptured(
  target: SupervisedComponentSnapshotGetter,
  component: SupervisedComponent,
  argumentsList: readonly [],
): ComponentSupervisorSnapshot;
function applyCaptured(
  target: CapturedSupervisedComponentMethod | typeof SUPERVISED_COMPONENT_SNAPSHOT,
  component: SupervisedComponent,
  argumentsList: readonly unknown[],
): unknown {
  const result: unknown = REFLECT_APPLY(target, component, argumentsList);
  return result;
}

function newRunnerHandle(binding: RunnerHandleRecord): ComponentRunnerHandle {
  return new ComponentRunnerHandle(COMPONENT_RUNNER_HANDLE_TOKEN, binding);
}

/**
 * Load one verified artifact in a host-owned process and return its opaque
 * supervisor handle. The artifact is the only executable input; callers
 * cannot provide a runner closure or alter the process loader binding.
 * Malformed artifact records are returned as redacted host failures rather
 * than crossing this public boundary as thrown parser errors.
 */
export function loadComponentRunnerHandle(
  artifactValue: unknown,
): ComponentHostResult<ComponentRunnerHandle> {
  const artifact = parseTrustedArtifact(artifactValue);
  if (
    artifact === undefined ||
    artifact === null ||
    artifact.artifactByteDigest !== artifact.artifactDigest
  ) {
    return componentFailure(
      "SYTUI_COMPONENT_INVALID_INPUT",
      "invalid-input",
      "component.artifact",
      ["a closed ComponentRunnerArtifact with canonical base64 artifactBytes"],
      ["malformed artifact record"],
      "provide canonical base64 artifact bytes and matching SHA-256 artifact and manifest digests",
    );
  }
  return componentSuccess(
    newRunnerHandle({
      artifact,
      instantiate: (
        trustedArtifact: TrustedArtifact,
        options: ProcessRunnerOptions,
      ): ComponentRunner => {
        if (!sameTrustedArtifact(artifact, trustedArtifact)) {
          throw new Error("the Component artifact changed before process startup");
        }
        return bindProcessComponentRunner(
          new ProcessComponentRunner(
            trustedArtifact.artifactBytes,
            copyProcessRunnerOptions(options),
          ),
        );
      },
    }),
  );
}

const TRUSTED_ARTIFACT_KEYS = [
  "artifactBytes",
  "artifactDigest",
  "manifestDigest",
  "semanticHash",
  "contractId",
  "contractRevision",
  "platform",
  "provenanceDigest",
  "publisher",
  "imports",
];
const PUBLISHER_KEYS = ["name", "source"];
const MAX_TRUSTED_IMPORTS = 32;
const MAX_TRUSTED_ARTIFACT_BASE64_LENGTH = 4 * Math.ceil(MAX_COMPONENT_ARTIFACT_BYTES / 3);
const TRUSTED_ARTIFACT_LIMITS: JsonPreflightLimits = Object.freeze({
  maxDepth: 8,
  maxContainerEntries: MAX_TRUSTED_IMPORTS + 32,
  maxNodes: MAX_TRUSTED_IMPORTS + 64,
  maxKeys: MAX_TRUSTED_IMPORTS + 96,
  maxStringCodeUnits: MAX_TRUSTED_ARTIFACT_BASE64_LENGTH + 16 * 1_024,
  maxStringBytes: MAX_TRUSTED_ARTIFACT_BASE64_LENGTH + 24 * 1_024,
  maxWork: 2 * MAX_TRUSTED_ARTIFACT_BASE64_LENGTH + 128 * 1_024,
});

interface TrustedArtifact extends ComponentRunnerArtifact {
  readonly artifactByteDigest: string;
}

interface RunnerHandleRecord {
  readonly artifact: TrustedArtifact;
  readonly instantiate: (
    trustedArtifact: TrustedArtifact,
    options: ProcessRunnerOptions,
  ) => ComponentRunner;
}

export function createComponentSupervisor(
  manifest: unknown,
  policy: unknown,
  runner: ComponentRunnerHandle,
  executionGate: ComponentExecutionGate = createComponentExecutionGate(),
  options: ComponentHostAdmissionOptions = {},
): ComponentHostResult<ComponentSupervisor> {
  return createSupervisor(manifest, policy, resolveRunnerHandle(runner), executionGate, options);
}

function createSupervisor(
  manifest: unknown,
  policy: unknown,
  runnerHandle: RunnerHandleRecord | null,
  executionGate: ComponentExecutionGate,
  options: ComponentHostAdmissionOptions,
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
  return createAdmittedSupervisor(admission.value, runnerHandle, executionGate);
}

function createAdmittedSupervisor(
  admission: ComponentHostAdmission,
  runnerHandle: RunnerHandleRecord,
  executionGate: ComponentExecutionGate,
): ComponentHostResult<ComponentSupervisor> {
  const currentPlatform = currentPlatformIdentifier();
  if (
    !containsString(admission.manifest.platforms, "universal") &&
    !containsString(admission.manifest.platforms, currentPlatform)
  ) {
    return trustFailure(
      admission.manifest,
      `a Component published for current platform ${currentPlatform} or universal`,
      joinStrings(admission.manifest.platforms, ","),
    );
  }
  const trustedArtifact = parseTrustedArtifact(trustedArtifactValue(admission.policy));
  if (trustedArtifact === null) {
    return componentFailure(
      "SYTUI_COMPONENT_IMPORT_DENIED",
      "security-refusal",
      "component.admit",
      ["a closed trusted artifact record"],
      ["malformed trusted artifact record"],
      "restore the trusted artifact record before startup",
      { instanceId: admission.manifest.instanceId },
      "never",
    );
  }
  if (trustedArtifact === undefined) {
    return componentFailure(
      "SYTUI_COMPONENT_IMPORT_DENIED",
      "security-refusal",
      "component.admit",
      ["a trusted artifact record before production runner instantiation"],
      ["missing trusted artifact record"],
      "load the Component through a trusted artifact loader before startup",
      { instanceId: admission.manifest.instanceId },
      "never",
    );
  }
  const trust = verifyTrustedArtifact(admission.manifest, trustedArtifact, currentPlatform);
  if (!trust.ok) return trust;
  const admissionOptions = admissionOptionsValue(admission);
  const clock = admissionOptions.clock ?? {
    now: (): number => admissionOptions.nowEpochMs ?? SYSTEM_CLOCK.now(),
  };
  if (!sameTrustedArtifact(runnerHandle.artifact, trustedArtifact)) {
    return trustFailure(
      admission.manifest,
      "the runner handle bound to the exact admitted artifact bytes and identity",
      "runner handle artifact mismatch",
    );
  }
  const profile = admission.manifest.resourceProfile;
  const profileFailure = productionProfileFailure(profile, admission.manifest.instanceId);
  if (profileFailure !== null) return profileFailure;
  const admittedExecutionGate = captureExecutionGate(executionGate);
  if (admittedExecutionGate === null)
    return executionGateAdmissionFailure(admission.manifest.instanceId);
  const createProcessOptions = (): ProcessRunnerOptions =>
    copyProcessRunnerOptions({
      allowedImports: admission.grant.imports,
      memoryBytes: profile.memoryBytes,
      stackBytes: profile.stackBytes,
      messageBytes: profile.messageBytes,
      outputBytes: profile.outputBytes,
    });
  const runnerSlot = createRunnerSlot();
  let facade: ComponentSupervisor;
  try {
    const component = new SupervisedComponent(
      admission,
      runnerSlot.runner,
      admittedExecutionGate,
      clock,
      () =>
        runnerSlot.bind(
          instantiateRestartRunner(
            runnerHandle,
            admission.manifest,
            trustedArtifact,
            currentPlatform,
            createProcessOptions,
          ),
        ),
    );
    facade = createSupervisorFacade(component);
  } catch {
    return componentFailure(
      "SYTUI_COMPONENT_RUNNER_DIED",
      "host-failure",
      "component.admit",
      ["a runner created after successful admission"],
      ["runner creation failed"],
      "discard the failed runner and retry with a verified Component artifact",
      { instanceId: admission.manifest.instanceId },
      "never",
    );
  }
  const result = componentSuccess(facade);
  let isolatedRunner: ComponentRunner;
  try {
    isolatedRunner = runnerHandle.instantiate(trustedArtifact, createProcessOptions());
  } catch {
    return componentFailure(
      "SYTUI_COMPONENT_RUNNER_DIED",
      "host-failure",
      "component.admit",
      ["a runner created after successful admission"],
      ["runner creation failed"],
      "discard the failed runner and retry with a verified Component artifact",
      { instanceId: admission.manifest.instanceId },
      "never",
    );
  }
  runnerSlot.bind(isolatedRunner);
  return result;
}

function executionGateAdmissionFailure(instanceId: string): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_IMPORT_DENIED",
    "security-refusal",
    "component.admit",
    ["an execution gate with an own data run method"],
    ["missing, inherited, or accessor execution gate run method"],
    "provide a host-owned execution gate with an own data run method",
    { instanceId },
    "never",
  );
}

interface RunnerSlot {
  readonly runner: ComponentRunner;
  bind(runner: ComponentRunner): ComponentRunner;
}

interface RunnerOperations {
  readonly start: ComponentRunner["start"];
  readonly turn: ComponentRunner["turn"];
  readonly stop: ComponentRunner["stop"];
  readonly forceDispose: ComponentRunner["forceDispose"];
}

function createRunnerSlot(): RunnerSlot {
  let current: RunnerOperations | null = null;
  const boundRunner = (): RunnerOperations => {
    if (current === null) throw new Error("the Component runner is not bound");
    return current;
  };
  const runner: ComponentRunner = {
    start: (request) => boundRunner().start(request),
    turn: (request) => boundRunner().turn(request),
    stop: (request) => boundRunner().stop(request),
    forceDispose: (request) => boundRunner().forceDispose(request),
  };
  return {
    runner,
    bind: (nextRunner) => {
      current = captureRunnerOperations(nextRunner);
      return runner;
    },
  };
}

function captureRunnerOperations(runner: ComponentRunner): RunnerOperations {
  const start = runner["start"];
  const turn = runner["turn"];
  const stop = runner["stop"];
  const forceDispose = runner["forceDispose"];
  return {
    start: (request) => REFLECT_APPLY(start, runner, [request]),
    turn: (request) => REFLECT_APPLY(turn, runner, [request]),
    stop: (request) => REFLECT_APPLY(stop, runner, [request]),
    forceDispose: (request) => REFLECT_APPLY(forceDispose, runner, [request]),
  };
}

export function createSupervisorFacade(component: SupervisedComponent): ComponentSupervisor {
  const currentPreventExtensions: unknown = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(
    Object,
    "preventExtensions",
  )?.value;
  if (currentPreventExtensions !== OBJECT_PREVENT_EXTENSIONS) {
    throw new TypeError("Object.preventExtensions changed after host initialization");
  }
  const readSnapshot = (): ComponentSupervisorSnapshot =>
    applyCaptured(SUPERVISED_COMPONENT_SNAPSHOT, component, []);
  const start = (): Promise<ComponentHostResult<ComponentStartReceipt>> =>
    applyCaptured(SUPERVISED_COMPONENT_START, component, []);
  const dispatch = (value: unknown): Promise<ComponentHostResult<ComponentTurnReceipt>> =>
    applyCaptured(SUPERVISED_COMPONENT_DISPATCH, component, [value]);
  const completeTask = (value: unknown): ComponentHostResult<ComponentTaskReceipt> =>
    applyCaptured(SUPERVISED_COMPONENT_COMPLETE_TASK, component, [value]);
  const cancelTask = (value: unknown): ComponentHostResult<ComponentTaskReceipt> =>
    applyCaptured(SUPERVISED_COMPONENT_CANCEL_TASK, component, [value]);
  const restart = (): Promise<ComponentHostResult<ComponentRestartReceipt>> =>
    applyCaptured(SUPERVISED_COMPONENT_RESTART, component, []);
  const close = (): Promise<ComponentHostResult<ComponentCloseReceipt>> =>
    applyCaptured(SUPERVISED_COMPONENT_CLOSE, component, []);
  const facade: ComponentSupervisor = {
    get snapshot(): ComponentSupervisorSnapshot {
      return readSnapshot();
    },
    start,
    dispatch,
    completeTask,
    cancelTask,
    restart,
    close,
  };

  OBJECT_DEFINE_PROPERTY(facade, "snapshot", {
    configurable: false,
    enumerable: true,
    get: readSnapshot,
  });
  OBJECT_DEFINE_PROPERTY(facade, "start", {
    configurable: false,
    enumerable: true,
    writable: false,
    value: start,
  });
  OBJECT_DEFINE_PROPERTY(facade, "dispatch", {
    configurable: false,
    enumerable: true,
    writable: false,
    value: dispatch,
  });
  OBJECT_DEFINE_PROPERTY(facade, "completeTask", {
    configurable: false,
    enumerable: true,
    writable: false,
    value: completeTask,
  });
  OBJECT_DEFINE_PROPERTY(facade, "cancelTask", {
    configurable: false,
    enumerable: true,
    writable: false,
    value: cancelTask,
  });
  OBJECT_DEFINE_PROPERTY(facade, "restart", {
    configurable: false,
    enumerable: true,
    writable: false,
    value: restart,
  });
  OBJECT_DEFINE_PROPERTY(facade, "close", {
    configurable: false,
    enumerable: true,
    writable: false,
    value: close,
  });
  OBJECT_SET_PROTOTYPE_OF(facade, null);
  OBJECT_PREVENT_EXTENSIONS(facade);
  return facade;
}

function processBoundaryAdmissionFailure(
  instanceId: string,
  reason: string,
): ComponentHostResult<never> {
  return componentFailure(
    "SYTUI_COMPONENT_IMPORT_DENIED",
    "security-refusal",
    "component.admit",
    ["a verified OS-level process boundary and bounded memory accounting backend"],
    [reason],
    "run on a supported runtime with the required process isolation boundary",
    { instanceId },
    "after-correction",
  );
}

function productionProfileFailure(
  profile: Pick<ProcessRunnerOptions, "memoryBytes" | "stackBytes">,
  instanceId: string,
): ComponentHostResult<never> | null {
  const violation = processResourceProfileViolation(profile);
  if (violation !== null) {
    return componentFailure(
      "SYTUI_COMPONENT_RESOURCE_LIMIT",
      "resource-limit",
      "component.admit",
      [`${violation.field} at least ${violation.minimumBytes}`],
      [`${violation.field}:${profile[violation.field]}`],
      "select a resource profile representable by the host process",
      { instanceId },
      "after-correction",
    );
  }
  const processBoundary = trustedProcessBoundaryAvailability();
  return processBoundary.ok
    ? null
    : processBoundaryAdmissionFailure(instanceId, processBoundary.reason);
}

function resolveRunnerHandle(runner: ComponentRunnerHandle): RunnerHandleRecord | null {
  return readRunnerHandleBinding(runner);
}

function parseTrustedArtifact(value: unknown): TrustedArtifact | null | undefined {
  if (value === undefined) return undefined;
  const normalized = detachJsonValue(value, TRUSTED_ARTIFACT_LIMITS);
  if (!normalized.ok || !isObject(normalized.value)) return null;
  const object = normalized.value;
  if (!hasExactDataKeys(object, TRUSTED_ARTIFACT_KEYS)) return null;
  const artifactBytes = readString(object, "artifactBytes");
  const artifactDigest = readString(object, "artifactDigest");
  const manifestDigest = readString(object, "manifestDigest");
  const semanticHash = readString(object, "semanticHash");
  const contractId = readString(object, "contractId");
  const contractRevision = readString(object, "contractRevision");
  const platform = readString(object, "platform");
  const provenanceDigest = readString(object, "provenanceDigest");
  const publisher = parsePublisher(object["publisher"]);
  const imports = parseImports(object["imports"]);
  const artifactData =
    artifactBytes === null
      ? null
      : decodeCanonicalBase64(artifactBytes, MAX_COMPONENT_ARTIFACT_BYTES);
  if (
    artifactBytes === null ||
    artifactBytes.length === 0 ||
    artifactBytes.length > MAX_TRUSTED_ARTIFACT_BASE64_LENGTH ||
    artifactBytes.length % 4 !== 0 ||
    artifactData === null ||
    artifactDigest === null ||
    !isSha256Digest(artifactDigest) ||
    manifestDigest === null ||
    !isSha256Digest(manifestDigest) ||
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
  const artifactByteDigest = sha256Hex(artifactData);
  return immutableRecord<TrustedArtifact>([
    ["artifactBytes", artifactBytes],
    ["artifactDigest", artifactDigest],
    ["manifestDigest", manifestDigest],
    ["semanticHash", semanticHash],
    ["contractId", "sytui.core"],
    ["contractRevision", contractRevision],
    ["platform", platform],
    ["provenanceDigest", provenanceDigest],
    ["publisher", publisher],
    ["imports", imports],
    ["artifactByteDigest", artifactByteDigest],
  ]);
}

function copyProcessRunnerOptions(options: ProcessRunnerOptions): ProcessRunnerOptions {
  return {
    allowedImports: copyRunnerStringList(options.allowedImports),
    memoryBytes: options.memoryBytes,
    stackBytes: options.stackBytes,
    messageBytes: options.messageBytes,
    outputBytes: options.outputBytes,
  };
}

function instantiateRestartRunner(
  runnerHandle: RunnerHandleRecord,
  manifest: ComponentHostAdmission["manifest"],
  trustedArtifact: TrustedArtifact,
  currentPlatform: string,
  createProcessOptions: () => ProcessRunnerOptions,
): ComponentRunner {
  const trust = verifyTrustedArtifact(manifest, trustedArtifact, currentPlatform);
  if (!trust.ok) throw new Error("the Component manifest changed before restart");
  if (!sameTrustedArtifact(runnerHandle.artifact, trustedArtifact)) {
    throw new Error("the Component artifact changed before restart");
  }
  return runnerHandle.instantiate(trustedArtifact, createProcessOptions());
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
  const canonicalManifest = canonicalManifestDigest(manifest);
  if (canonicalManifest === null) {
    return trustFailure(
      manifest,
      "a detached canonical manifest with a stable SHA-256 digest",
      "manifest canonicalization failed",
    );
  }
  if (artifact.manifestDigest !== canonicalManifest) {
    return trustFailure(
      manifest,
      "the trusted artifact manifestDigest to match the complete canonical admitted manifest",
      "trusted artifact manifest binding mismatch",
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
    left.manifestDigest === right.manifestDigest &&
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
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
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
  if (typeof value !== "object" || value === null || !isDetachedArray(value)) return null;
  if (value.length > MAX_TRUSTED_IMPORTS) return null;
  const imports: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    if (typeof entry !== "string" || !isImport(entry) || containsString(imports, entry))
      return null;
    imports[index] = entry;
  }
  return immutableArray(imports);
}

function parsePublisher(
  value: unknown,
): Readonly<{ readonly name: string; readonly source: string }> | null {
  const object = asObject(value);
  const name = object === null ? null : readString(object, "name");
  const source = object === null ? null : readString(object, "source");
  return object !== null &&
    hasExactDataKeys(object, PUBLISHER_KEYS) &&
    name !== null &&
    source !== null &&
    name.length > 0 &&
    name.length <= 256 &&
    source.length > 0 &&
    source.length <= 256 &&
    hasHttpsPrefix(source)
    ? immutableRecord([
        ["name", name],
        ["source", source],
      ])
    : null;
}

function isImport(value: string): boolean {
  return (
    value === "sytui:diagnostics/write" ||
    value === "sytui:task/timer" ||
    /^sytui:application\/[a-z][a-z0-9.-]{0,63}\/(?:command|snapshot)$/u.test(value)
  );
}

function hasHttpsPrefix(value: string): boolean {
  const prefix = "https://";
  if (value.length < prefix.length) return false;
  for (let index = 0; index < prefix.length; index += 1) {
    if (
      REFLECT_APPLY(STRING_CHAR_CODE_AT, value, [index]) !==
      REFLECT_APPLY(STRING_CHAR_CODE_AT, prefix, [index])
    ) {
      return false;
    }
  }
  return true;
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !isDetachedArray(value);
}

function asObject(value: unknown): Readonly<Record<string, unknown>> | null {
  return isObject(value) ? value : null;
}

function readString(object: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = object[key];
  return typeof value === "string" ? value : null;
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let leftIndex = 0; leftIndex < left.length; leftIndex += 1) {
    const leftValue = left[leftIndex];
    let found = false;
    for (let rightIndex = 0; rightIndex < right.length; rightIndex += 1) {
      if (leftValue === right[rightIndex]) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

function containsString(values: readonly string[], candidate: string): boolean {
  for (let index = 0; index < values.length; index += 1) {
    if (values[index] === candidate) return true;
  }
  return false;
}

function joinStrings(values: readonly string[], separator: string): string {
  let output = "";
  for (let index = 0; index < values.length; index += 1) {
    if (index > 0) output += separator;
    output += values[index] ?? "";
  }
  return output;
}
