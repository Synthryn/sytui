import { ControllerInputError, type ControllerResult } from "./shared.ts";
import {
  isBoundedToken as isBoundedQuestionToken,
  isPlainRecord as isRecord,
  normalizeQuestionAnswers,
  normalizeQuestionPrompt,
  normalizeQuestionRequest,
} from "./queue-validation.ts";
import {
  MAX_QUESTION_ANSWERS,
  MAX_QUESTION_COUNT,
  MAX_QUESTION_HEADER_LENGTH,
  MAX_QUESTION_ID_LENGTH,
  MAX_QUESTION_OPTIONS,
  MAX_QUESTION_TEXT_LENGTH,
  MAX_QUESTION_TOKEN_LENGTH,
  MIN_QUESTION_OPTIONS,
  type QuestionAnswer,
  type QuestionHistoryEntry,
  type QuestionResolution,
  type QuestionRequest,
  type QuestionRequestSnapshot,
} from "./question-snapshot.ts";
import { freezeQuestionAnswers } from "./question-input.ts";

const QUESTION_VALIDATION = Object.freeze({
  id: MAX_QUESTION_ID_LENGTH,
  token: MAX_QUESTION_TOKEN_LENGTH,
  text: MAX_QUESTION_TEXT_LENGTH,
  header: MAX_QUESTION_HEADER_LENGTH,
  count: MAX_QUESTION_COUNT,
  minimumOptions: MIN_QUESTION_OPTIONS,
  maximumOptions: MAX_QUESTION_OPTIONS,
  maximumAnswers: MAX_QUESTION_ANSWERS,
});

export function normalizeRequests(requests: readonly QuestionRequest[]): QuestionRequest[] {
  return requests.map((request) => {
    const normalized = normalizeRequest(request);
    if (!normalized.ok) throw new ControllerInputError("unbounded or malformed request");
    return normalized.value;
  });
}

export function normalizeHistory(history: readonly QuestionHistoryEntry[]): QuestionHistoryEntry[] {
  return history.map((entry) => {
    try {
      if (!isRecord(entry)) throw new ControllerInputError("invalid record");
      const request = normalizeRequest(entry);
      if (!request.ok || typeof entry.revision !== "bigint" || !isResolution(entry.resolution)) {
        throw new ControllerInputError("invalid record");
      }
      const snapshot = withInstanceToken(request.value, entry.instanceToken);
      const answers = normalizeAnswers(snapshot, entry.answers);
      if (!answers.ok) throw new ControllerInputError("invalid answers");
      return Object.freeze({
        ...snapshot,
        answers: freezeQuestionAnswers(answers.value),
        resolution: entry.resolution,
        revision: entry.revision,
      });
    } catch (cause: unknown) {
      throw new ControllerInputError("question history contains an invalid record", { cause });
    }
  });
}

export function normalizeRequest(request: QuestionRequest): ControllerResult<QuestionRequest> {
  return normalizeQuestionRequest(request, QUESTION_VALIDATION);
}

export function normalizeAnswers(
  request: QuestionRequestSnapshot,
  answers: readonly QuestionAnswer[],
): ControllerResult<readonly QuestionAnswer[]> {
  return normalizeQuestionAnswers(request, answers, QUESTION_VALIDATION);
}

export function withInstanceToken(
  request: QuestionRequest,
  instanceToken: string,
): QuestionRequestSnapshot {
  if (!isBoundedToken(instanceToken)) {
    throw new ControllerInputError("question instance tokens must be bounded");
  }
  return Object.freeze({
    ...request,
    questions: Object.freeze(
      request.questions.map((prompt) => normalizeQuestionPrompt(prompt, QUESTION_VALIDATION)),
    ),
    instanceToken,
  });
}

// Process-wide uniqueness counter for generated token namespaces; carries no app state.
let tokenNamespaceSequence = 0n;

export function defaultTokenNamespace(): string {
  const sequence = (tokenNamespaceSequence++).toString(36);
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `${sequence}-${globalThis.crypto.randomUUID()}`;
  }
  return `${sequence}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function safeTokenFactory(factory: () => string): unknown {
  try {
    return factory();
  } catch {
    return undefined;
  }
}

export function hydrationArray<Value>(
  value: readonly Value[] | undefined,
  field: "pending" | "history",
): readonly Value[] {
  if (value === undefined) return [];
  if (Object.prototype.toString.call(value) !== "[object Array]") {
    throw new ControllerInputError(`question ${field} must be an array`);
  }
  return Array.from(value);
}

export function boundedMaximum(value: number | undefined, maximum: number): number {
  if (value === undefined) return maximum;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new ControllerInputError("question queue bounds must be positive integers");
  }
  return Math.min(value, maximum);
}

export function isBoundedToken(value: unknown): value is string {
  return isBoundedQuestionToken(value, MAX_QUESTION_TOKEN_LENGTH);
}

export function isBoundedIndex(value: number | undefined, length: number): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value < length;
}

function isResolution(value: string): value is QuestionResolution {
  return value === "replied" || value === "cancelled" || value === "expired";
}
