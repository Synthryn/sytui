import { performance as monotonicPerformance } from "node:perf_hooks";
import {
  componentFailure,
  componentSuccess,
  type ComponentExecutionGate,
  type ComponentHostAdmission,
  type ComponentHostAdmissionOptions,
  type ComponentHostClock,
  type ComponentHostResult,
  type ComponentRunner,
} from "./contracts.ts";
import { admitComponentHost, admissionOptionsValue, trustedArtifactValue } from "./policy.ts";
import {
  bindProcessComponentRunner,
  ProcessComponentRunner,
  processResourceProfileViolation,
  type ProcessRunnerOptions,
} from "./process-runner.ts";
import { trustedProcessBoundaryAvailability } from "./process-boundary.ts";
import { copyRunnerStringList } from "./runner-input.ts";
import { captureExecutionGate, createComponentExecutionGate } from "./execution-gate.ts";
import { SupervisedComponent } from "./supervised-component.ts";
import {
  newRunnerHandle,
  resolveRunnerHandle,
  type ComponentRunnerHandle,
  type ComponentSupervisor,
  type RunnerHandleRecord,
  type TrustedArtifact,
} from "./supervisor-state.ts";
import { createRunnerSlot } from "./supervisor-shutdown.ts";
import { createSupervisorFacade } from "./supervisor-lifecycle.ts";
import {
  containsString,
  currentPlatformIdentifier,
  joinStrings,
  parseTrustedArtifact,
  sameTrustedArtifact,
  trustFailure,
  verifyTrustedArtifact,
} from "./supervisor-validation.ts";

const SYSTEM_CLOCK: ComponentHostClock = { now: (): number => monotonicPerformance.now() };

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
  const clock = admissionOptions.clock ?? SYSTEM_CLOCK;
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
    `run on a supported runtime with the required process isolation boundary: ${reason}`,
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
