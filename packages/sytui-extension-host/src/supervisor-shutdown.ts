import type { ComponentRunner } from "./contracts.ts";

const REFLECT_APPLY = Reflect.apply;

export interface RunnerSlot {
  readonly runner: ComponentRunner;
  bind(runner: ComponentRunner): ComponentRunner;
}

interface RunnerOperations {
  readonly start: ComponentRunner["start"];
  readonly turn: ComponentRunner["turn"];
  readonly stop: ComponentRunner["stop"];
  readonly forceDispose: ComponentRunner["forceDispose"];
}

/** Keep the active runner private while restart and shutdown retain stable calls. */
export function createRunnerSlot(): RunnerSlot {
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
