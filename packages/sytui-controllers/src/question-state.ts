import type { TextInputController } from "./text-input.ts";

export interface QuestionCustomInputState {
  readonly controller: TextInputController;
  readonly unsubscribe: () => void;
}

/** Mutable implementation state kept outside the public question snapshot. */
export interface QuestionQueueState {
  nextInstance: bigint;
  readonly instanceTokenFactory: () => string;
  readonly tokenNamespace: string;
  readonly customInputs: Map<string, QuestionCustomInputState>;
}

export function createQuestionState(
  instanceTokenFactory: () => string,
  tokenNamespace: string,
  nextInstance: bigint,
): QuestionQueueState {
  return {
    nextInstance,
    instanceTokenFactory,
    tokenNamespace,
    customInputs: new Map(),
  };
}

export function defaultQuestionInstanceToken(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `question-${globalThis.crypto.randomUUID()}`;
  }
  return `question-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function disposeQuestionState(state: QuestionQueueState): void {
  for (const [key, retained] of state.customInputs) {
    retained.unsubscribe();
    retained.controller.dispose();
    state.customInputs.delete(key);
  }
}

export function releaseQuestionInputs(
  state: QuestionQueueState,
  id: string,
  instanceToken: string,
): void {
  const prefix = `${id}\u0000${instanceToken}\u0000`;
  for (const [key, retained] of state.customInputs) {
    if (!key.startsWith(prefix)) continue;
    retained.unsubscribe();
    retained.controller.dispose();
    state.customInputs.delete(key);
  }
}
