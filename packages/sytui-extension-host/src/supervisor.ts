import {
  componentSuccess,
  type ComponentExecutionGate,
  type ComponentHostAdmissionOptions,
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
import { admitComponentHost } from "./policy.ts";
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

export function createComponentSupervisor(
  manifest: unknown,
  policy: unknown,
  runner: ComponentRunner,
  executionGate: ComponentExecutionGate,
  options: ComponentHostAdmissionOptions = {},
): ComponentHostResult<ComponentSupervisor> {
  const admission = admitComponentHost(manifest, policy, options);
  if (!admission.ok) return admission;
  const clock = options.clock ?? {
    now: (): number => options.nowEpochMs ?? SYSTEM_CLOCK.now(),
  };
  return componentSuccess(new SupervisedComponent(admission.value, runner, executionGate, clock));
}
