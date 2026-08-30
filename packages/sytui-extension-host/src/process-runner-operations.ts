import type {
  ComponentRunner,
  ComponentRunnerStartRequest,
  ComponentRunnerStopRequest,
  ComponentRunnerTurnRequest,
} from "./contracts.ts";

const REFLECT_APPLY = Reflect.apply;

type ProcessRunnerStart = (
  this: ComponentRunner,
  request: ComponentRunnerStartRequest,
) => Promise<unknown>;
type ProcessRunnerTurn = (
  this: ComponentRunner,
  request: ComponentRunnerTurnRequest,
) => Promise<unknown>;
type ProcessRunnerStop = (
  this: ComponentRunner,
  request: ComponentRunnerStopRequest,
) => Promise<void>;
type ProcessRunnerForceDispose = (
  this: ComponentRunner,
  request: ComponentRunnerStopRequest,
) => Promise<void>;

type ProcessRunnerMethod =
  | ProcessRunnerStart
  | ProcessRunnerTurn
  | ProcessRunnerStop
  | ProcessRunnerForceDispose;

export interface ProcessRunnerOperations {
  readonly start: ProcessRunnerStart;
  readonly turn: ProcessRunnerTurn;
  readonly stop: ProcessRunnerStop;
  readonly forceDispose: ProcessRunnerForceDispose;
}

export function captureProcessRunnerOperations(prototype: object): ProcessRunnerOperations {
  return {
    start: captureProcessRunnerMethod(prototype, "start"),
    turn: captureProcessRunnerMethod(prototype, "turn"),
    stop: captureProcessRunnerMethod(prototype, "stop"),
    forceDispose: captureProcessRunnerMethod(prototype, "forceDispose"),
  };
}

export function bindCapturedProcessRunner(
  runner: ComponentRunner,
  operations: ProcessRunnerOperations,
): ComponentRunner {
  return {
    start: (request) => REFLECT_APPLY(operations.start, runner, [request]),
    turn: (request) => REFLECT_APPLY(operations.turn, runner, [request]),
    stop: (request) => REFLECT_APPLY(operations.stop, runner, [request]),
    forceDispose: (request) => REFLECT_APPLY(operations.forceDispose, runner, [request]),
  };
}

function captureProcessRunnerMethod(prototype: object, name: "start"): ProcessRunnerStart;
function captureProcessRunnerMethod(prototype: object, name: "turn"): ProcessRunnerTurn;
function captureProcessRunnerMethod(prototype: object, name: "stop"): ProcessRunnerStop;
function captureProcessRunnerMethod(
  prototype: object,
  name: "forceDispose",
): ProcessRunnerForceDispose;
function captureProcessRunnerMethod(
  prototype: object,
  name: "start" | "turn" | "stop" | "forceDispose",
): ProcessRunnerMethod {
  const method: unknown = Object.getOwnPropertyDescriptor(prototype, name)?.value;
  if (!isProcessRunnerMethod(method)) {
    throw new TypeError(`the process runner ${name} operation is unavailable`);
  }
  return method;
}

function isProcessRunnerMethod(value: unknown): value is ProcessRunnerMethod {
  return typeof value === "function";
}
