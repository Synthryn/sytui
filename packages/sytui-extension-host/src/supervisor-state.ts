import type {
  ComponentCloseReceipt,
  ComponentHostResult,
  ComponentRestartReceipt,
  ComponentRunner,
  ComponentRunnerArtifact,
  ComponentStartReceipt,
  ComponentSupervisorSnapshot,
  ComponentTaskReceipt,
  ComponentTurnReceipt,
} from "./contracts.ts";
import type { ProcessRunnerOptions } from "./process-runner.ts";

const COMPONENT_RUNNER_HANDLE_TOKEN = {};

export interface ComponentSupervisor {
  readonly snapshot: ComponentSupervisorSnapshot;
  start(): Promise<ComponentHostResult<ComponentStartReceipt>>;
  dispatch(value: unknown): Promise<ComponentHostResult<ComponentTurnReceipt>>;
  completeTask(value: unknown): ComponentHostResult<ComponentTaskReceipt>;
  cancelTask(value: unknown): ComponentHostResult<ComponentTaskReceipt>;
  restart(): Promise<ComponentHostResult<ComponentRestartReceipt>>;
  close(): Promise<ComponentHostResult<ComponentCloseReceipt>>;
}

export interface TrustedArtifact extends ComponentRunnerArtifact {
  readonly artifactByteDigest: string;
}

export interface RunnerHandleRecord {
  readonly artifact: TrustedArtifact;
  readonly instantiate: (
    trustedArtifact: TrustedArtifact,
    options: ProcessRunnerOptions,
  ) => ComponentRunner;
}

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

export function newRunnerHandle(binding: RunnerHandleRecord): ComponentRunnerHandle {
  return new ComponentRunnerHandle(COMPONENT_RUNNER_HANDLE_TOKEN, binding);
}

export function resolveRunnerHandle(runner: ComponentRunnerHandle): RunnerHandleRecord | null {
  return readRunnerHandleBinding(runner);
}
