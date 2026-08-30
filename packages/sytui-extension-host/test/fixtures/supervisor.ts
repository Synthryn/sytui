import {
  componentFailure,
  componentSuccess,
  type ComponentExecutionGate,
  type ComponentHostAdmissionOptions,
  type ComponentHostResult,
  type ComponentRunner,
} from "../../src/contracts.ts";
import { admitComponentHost } from "../../src/policy.ts";
import { SupervisedComponent } from "../../src/supervised-component.ts";
import { createSupervisorFacade, type ComponentSupervisor } from "../../src/supervisor.ts";
import { captureExecutionGate } from "../../src/execution-gate.ts";

export function createComponentSupervisorForTest(
  manifest: unknown,
  policy: unknown,
  runner: ComponentRunner,
  executionGate: ComponentExecutionGate,
  options: ComponentHostAdmissionOptions = {},
): ComponentHostResult<ComponentSupervisor> {
  const admission = admitComponentHost(manifest, policy, options);
  if (!admission.ok) return admission;
  const currentPlatform = process.platform === "win32" ? "windows" : process.platform;
  if (
    !admission.value.manifest.platforms.includes("universal") &&
    !admission.value.manifest.platforms.includes(currentPlatform)
  ) {
    return componentFailure(
      "SYTUI_COMPONENT_IMPORT_DENIED",
      "security-refusal",
      "component.admit",
      [`a Component published for current platform ${currentPlatform} or universal`],
      [admission.value.manifest.platforms.join(",")],
      "discard the artifact and select one trusted for this SyTUI host",
      { instanceId: admission.value.manifest.instanceId },
      "never",
    );
  }
  const admittedExecutionGate = captureExecutionGate(executionGate);
  if (admittedExecutionGate === null) {
    return componentFailure(
      "SYTUI_COMPONENT_IMPORT_DENIED",
      "security-refusal",
      "component.admit",
      ["an execution gate with an own data run method"],
      ["missing, inherited, or accessor execution gate run method"],
      "provide a host-owned execution gate with an own data run method",
      { instanceId: admission.value.manifest.instanceId },
      "never",
    );
  }
  const clock = options.clock ?? {
    now: (): number => options.nowEpochMs ?? Date.now(),
  };
  return componentSuccess(
    createSupervisorFacade(
      new SupervisedComponent(admission.value, runner, admittedExecutionGate, clock),
    ),
  );
}
