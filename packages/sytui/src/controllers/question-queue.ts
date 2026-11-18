import {
  ControllerBase,
  ControllerInputError,
  invalidInput,
  type ControllerDispatch,
  type ControllerResult,
} from "./shared.ts";
import { defaultTokenNamespace, mintInstanceToken, safeTokenFactory } from "./queue-validation.ts";
import { TextInputController } from "./text-input.ts";
import {
  customInputKey,
  draftAnswersForRequest,
  emptyQuestionAnswers,
  freezeQuestionAnswers,
  isBoundedQuestionText,
} from "./question-input.ts";
import { dispatchQuestionCommand } from "./question-command.ts";
import {
  createQuestionState,
  defaultQuestionInstanceToken,
  disposeQuestionState,
  releaseQuestionInputs,
  type QuestionQueueState,
} from "./question-state.ts";
import {
  boundedMaximum,
  hydrationArray,
  isBoundedIndex,
  isBoundedToken,
  normalizeAnswers,
  normalizeHistory,
  normalizeRequest,
  normalizeRequests,
  withInstanceToken,
} from "./question-validation.ts";
import {
  MAX_QUESTION_HISTORY,
  MAX_QUESTION_ID_LENGTH,
  MAX_QUESTION_PENDING,
  MAX_QUESTION_TEXT_LENGTH,
  MAX_QUESTION_TOKEN_LENGTH,
  type QuestionAnswer,
  type QuestionControllerInput,
  type QuestionDraft,
  type QuestionHistoryEntry,
  type QuestionQueueOptions,
  type QuestionQueueSnapshot,
  type QuestionRequest,
  type QuestionRequestSnapshot,
  type QuestionResolution,
} from "./question-snapshot.ts";
import { success, failure } from "../runtime/result.ts";

/**
 * Bounded, transport-neutral question lifecycle state.
 *
 * Resolution always requires the request's current instance token. A reused
 * request ID can therefore never settle a newer request instance.
 */
export class QuestionQueueController extends ControllerBase<QuestionQueueSnapshot> {
  readonly #state: QuestionQueueState;

  constructor(options: QuestionQueueOptions = {}) {
    const maxPending = boundedMaximum(options.maxPending, MAX_QUESTION_PENDING);
    const maxHistory = boundedMaximum(options.maxHistory, MAX_QUESTION_HISTORY);
    const tokenFactory = options.instanceTokenFactory ?? defaultQuestionInstanceToken;
    const completeHistory = normalizeHistory(hydrationArray(options.history, "history"));
    const historyTokens = new Set<string>(completeHistory.map((entry) => entry.instanceToken));
    if (historyTokens.size !== completeHistory.length) {
      throw new ControllerInputError("question instance tokens must be unique");
    }
    const tokenNamespace = defaultTokenNamespace();
    let nextInstance = 0n;
    const pendingInputTokens = new Set<string>();
    const usedTokens = new Set<string>(historyTokens);
    const pending = normalizeRequests(hydrationArray(options.pending, "pending")).map((request) => {
      const inputToken = request.instanceToken;
      if (inputToken !== undefined) {
        if (historyTokens.has(inputToken) || pendingInputTokens.has(inputToken)) {
          throw new ControllerInputError("question instance tokens must be unique");
        }
        pendingInputTokens.add(inputToken);
      }
      const instanceToken = mintInstanceToken({
        prefix: "question",
        seed: inputToken,
        generated: inputToken ?? safeTokenFactory(tokenFactory),
        namespace: tokenNamespace,
        used: usedTokens,
        nextSequence: () => {
          const sequence = nextInstance;
          nextInstance += 1n;
          return sequence;
        },
        maximumLength: MAX_QUESTION_TOKEN_LENGTH,
        sequenceError: "question instance token sequence exceeded its bound",
        uniquenessError: "question instance token source did not provide a unique token",
      });
      usedTokens.add(instanceToken);
      return withInstanceToken(request, instanceToken);
    });
    if (pending.length > maxPending) {
      throw new ControllerInputError(
        `question queue admits at most ${String(maxPending)} pending requests`,
      );
    }
    const pendingIds = new Set<string>();
    for (const request of pending) {
      if (pendingIds.has(request.id)) throw new ControllerInputError("question IDs must be unique");
      pendingIds.add(request.id);
    }
    super(
      Object.freeze({
        kind: "question-queue" as const,
        revision: 0n,
        status: "active" as const,
        pending: Object.freeze(pending),
        history: Object.freeze(completeHistory.slice(-maxHistory)),
        maxPending,
        maxHistory,
        drafts: Object.freeze([]),
      }),
    );
    this.#state = createQuestionState(tokenFactory, tokenNamespace, nextInstance);
  }

  enqueue(request: QuestionRequest): ControllerResult<QuestionQueueSnapshot> {
    const active = this.active("question.enqueue");
    if (!active.ok) return active;
    const normalized = normalizeRequest(request);
    if (!normalized.ok) return normalized;
    if (this.snapshot.pending.some((candidate) => candidate.id === normalized.value.id)) {
      return failure(
        invalidInput("question.enqueue", normalized.value.id, "a request ID not already pending"),
      );
    }
    if (this.snapshot.pending.length >= this.snapshot.maxPending) {
      return failure(
        invalidInput(
          "question.enqueue",
          String(this.snapshot.pending.length),
          "a queue below its bound",
        ),
      );
    }
    const inputToken = normalized.value.instanceToken;
    if (inputToken !== undefined && this.hasToken(inputToken)) {
      return failure(
        invalidInput("question.enqueue", inputToken, "a request instance token not used before"),
      );
    }
    const instanceToken = this.nextInstanceToken(inputToken);
    return this.commitSnapshot(
      "question.enqueue",
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        pending: Object.freeze([
          ...this.snapshot.pending,
          withInstanceToken(normalized.value, instanceToken),
        ]),
      }),
    );
  }

  reply(
    id: string,
    instanceToken: string | undefined,
    answers: readonly QuestionAnswer[],
  ): ControllerResult<QuestionQueueSnapshot> {
    return this.resolve(id, instanceToken, answers, "replied");
  }

  /** Toggle one option in the bounded draft for a pending request. */
  select(
    id: string,
    instanceToken: string | undefined,
    questionIndex: number | undefined,
    optionIndex: number | undefined,
  ): ControllerResult<QuestionQueueSnapshot> {
    const request = this.pendingRequest(id, instanceToken, "question.select");
    if (!request.ok) return request;
    if (
      !isBoundedIndex(questionIndex, request.value.questions.length) ||
      !isBoundedIndex(optionIndex, request.value.questions[questionIndex]?.options.length ?? 0)
    ) {
      return failure(
        invalidInput(
          "question.select",
          `${String(questionIndex ?? "missing")}:${String(optionIndex ?? "missing")}`,
          "a current question and option index",
        ),
      );
    }
    const prompt = request.value.questions[questionIndex];
    const option = prompt?.options[optionIndex];
    if (prompt === undefined || option === undefined) {
      return failure(invalidInput("question.select", "missing", "a current question option"));
    }
    const existing = this.snapshot.drafts.find(
      (draft) =>
        draft.id === request.value.id && draft.instanceToken === request.value.instanceToken,
    );
    const answers: QuestionAnswer[] =
      existing === undefined
        ? request.value.questions.map(() => [])
        : existing.answers.map((answer) => [...answer]);
    const current = answers[questionIndex] ?? [];
    const selected = current.includes(option.label);
    const next = prompt.multiple
      ? selected
        ? current.filter((label) => label !== option.label)
        : [...current, option.label]
      : [option.label];
    answers[questionIndex] = next;
    const draft: QuestionDraft = Object.freeze({
      id: request.value.id,
      instanceToken: request.value.instanceToken,
      answers: freezeQuestionAnswers(answers),
    });
    const revision = this.nextRevision();
    return this.commitSnapshot(
      "question.select",
      Object.freeze({
        ...this.snapshot,
        revision,
        drafts: Object.freeze([
          ...this.snapshot.drafts.filter(
            (candidate) =>
              candidate.id !== draft.id || candidate.instanceToken !== draft.instanceToken,
          ),
          draft,
        ]),
      }),
    );
  }

  /** Return the current draft for a pending request, if one exists. */
  draftAnswers(
    id: string,
    instanceToken: string | undefined,
  ): readonly QuestionAnswer[] | undefined {
    if (!isBoundedToken(instanceToken)) return undefined;
    return this.snapshot.drafts.find(
      (draft) => draft.id === id && draft.instanceToken === instanceToken,
    )?.answers;
  }

  /** Return the retained text controller for one custom prompt. */
  customInput(
    id: string,
    instanceToken: string | undefined,
    questionIndex: number,
  ): TextInputController | undefined {
    const request = this.pendingRequest(id, instanceToken, "question.custom-input");
    if (!request.ok || !isBoundedIndex(questionIndex, request.value.questions.length)) {
      return undefined;
    }
    const prompt = request.value.questions[questionIndex];
    if (prompt === undefined || !prompt.custom) return undefined;
    const key = customInputKey(request.value.id, request.value.instanceToken, questionIndex);
    const retained = this.#state.customInputs.get(key);
    if (retained !== undefined) return retained.controller;
    const draft = this.draftAnswers(request.value.id, request.value.instanceToken);
    const initial = draft?.[questionIndex]?.[0] ?? "";
    const input = new TextInputController({
      value: isBoundedQuestionText(initial, MAX_QUESTION_TEXT_LENGTH) ? initial : "",
      maxLength: MAX_QUESTION_TEXT_LENGTH,
    });
    const unsubscribe = input.subscribe((snapshot) => {
      this.updateCustomDraft(
        request.value.id,
        request.value.instanceToken,
        questionIndex,
        snapshot.value,
      );
    });
    this.#state.customInputs.set(key, Object.freeze({ controller: input, unsubscribe }));
    return input;
  }

  override dispose(): ControllerResult<null> {
    const result = super.dispose();
    disposeQuestionState(this.#state);
    return result;
  }

  cancel(id: string, instanceToken: string | undefined): ControllerResult<QuestionQueueSnapshot> {
    const request = this.pendingRequest(id, instanceToken, "question.cancel");
    if (!request.ok) return request;
    return this.commitResolution(
      request.value,
      emptyQuestionAnswers(request.value),
      "cancelled",
      "question.cancel",
    );
  }

  reject(id: string, instanceToken: string | undefined): ControllerResult<QuestionQueueSnapshot> {
    return this.cancel(id, instanceToken);
  }

  expire(id: string, instanceToken: string | undefined): ControllerResult<QuestionQueueSnapshot> {
    const request = this.pendingRequest(id, instanceToken, "question.expire");
    if (!request.ok) return request;
    return this.commitResolution(
      request.value,
      emptyQuestionAnswers(request.value),
      "expired",
      "question.expire",
    );
  }

  dispatch(
    input: QuestionControllerInput,
  ): ControllerResult<ControllerDispatch<QuestionQueueSnapshot>> {
    const active = this.active("question.dispatch");
    if (!active.ok) return active;
    return dispatchQuestionCommand(this, input);
  }

  private resolve(
    id: string,
    instanceToken: string | undefined,
    answers: readonly QuestionAnswer[],
    resolution: QuestionResolution,
  ): ControllerResult<QuestionQueueSnapshot> {
    const request = this.pendingRequest(id, instanceToken, "question.reply");
    if (!request.ok) return request;
    const normalized = normalizeAnswers(request.value, answers);
    if (!normalized.ok) return normalized;
    return this.commitResolution(request.value, normalized.value, resolution, "question.reply");
  }

  private pendingRequest(
    id: string,
    instanceToken: string | undefined,
    operation: string,
  ): ControllerResult<QuestionRequestSnapshot> {
    if (typeof id !== "string" || id.length === 0 || id.length > MAX_QUESTION_ID_LENGTH) {
      return failure(invalidInput(operation, id, "a bounded request ID"));
    }
    if (!isBoundedToken(instanceToken)) {
      return failure(
        invalidInput(operation, instanceToken ?? "missing", "the request instance token"),
      );
    }
    const request = this.snapshot.pending.find((candidate) => candidate.id === id);
    if (request === undefined) {
      return failure(invalidInput(operation, id, "an existing pending request ID"));
    }
    if (request.instanceToken !== instanceToken) {
      return failure(invalidInput(operation, instanceToken, "the current request instance token"));
    }
    return success(request);
  }

  private commitResolution(
    request: QuestionRequestSnapshot,
    answers: readonly QuestionAnswer[],
    resolution: QuestionResolution,
    operation: string,
  ): ControllerResult<QuestionQueueSnapshot> {
    const revision = this.nextRevision();
    const record: QuestionHistoryEntry = Object.freeze({
      ...request,
      answers: freezeQuestionAnswers(answers),
      resolution,
      revision,
    });
    const result = this.commitSnapshot(
      operation,
      Object.freeze({
        ...this.snapshot,
        revision,
        pending: Object.freeze(
          this.snapshot.pending.filter((candidate) => candidate.id !== request.id),
        ),
        history: Object.freeze([...this.snapshot.history, record].slice(-this.snapshot.maxHistory)),
        drafts: Object.freeze(
          this.snapshot.drafts.filter(
            (candidate) =>
              candidate.id !== request.id || candidate.instanceToken !== request.instanceToken,
          ),
        ),
      }),
    );
    if (result.ok) releaseQuestionInputs(this.#state, request.id, request.instanceToken);
    return result;
  }

  private updateCustomDraft(
    id: string,
    instanceToken: string,
    questionIndex: number,
    text: string,
  ): void {
    const active = this.active("question.custom-input");
    if (!active.ok || !isBoundedQuestionText(text, MAX_QUESTION_TEXT_LENGTH)) {
      if (text.trim().length === 0) this.clearCustomDraft(id, instanceToken, questionIndex);
      return;
    }
    const request = this.snapshot.pending.find(
      (candidate) => candidate.id === id && candidate.instanceToken === instanceToken,
    );
    if (request === undefined || !request.questions[questionIndex]?.custom) return;
    const existing = this.snapshot.drafts.find(
      (candidate) => candidate.id === id && candidate.instanceToken === instanceToken,
    );
    const answers = draftAnswersForRequest(request, existing?.answers);
    const current = answers[questionIndex] ?? [];
    if (current.length === 1 && current[0] === text) return;
    answers[questionIndex] = [text];
    this.commitSnapshot(
      "question.custom-input",
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        drafts: Object.freeze([
          ...this.snapshot.drafts.filter(
            (candidate) => candidate.id !== id || candidate.instanceToken !== instanceToken,
          ),
          Object.freeze({ id, instanceToken, answers: freezeQuestionAnswers(answers) }),
        ]),
      }),
    );
  }

  private clearCustomDraft(id: string, instanceToken: string, questionIndex: number): void {
    const request = this.snapshot.pending.find(
      (candidate) => candidate.id === id && candidate.instanceToken === instanceToken,
    );
    if (request === undefined || questionIndex < 0 || questionIndex >= request.questions.length)
      return;
    const existing = this.snapshot.drafts.find(
      (candidate) => candidate.id === id && candidate.instanceToken === instanceToken,
    );
    if (existing === undefined || existing.answers[questionIndex]?.length !== 1) return;
    const answers = draftAnswersForRequest(request, existing.answers);
    if ((answers[questionIndex] ?? []).length === 0) return;
    answers[questionIndex] = [];
    const hasAnswer = answers.some((answer) => answer.length > 0);
    const drafts = this.snapshot.drafts.filter(
      (candidate) => candidate.id !== id || candidate.instanceToken !== instanceToken,
    );
    if (hasAnswer) {
      drafts.push(Object.freeze({ id, instanceToken, answers: freezeQuestionAnswers(answers) }));
    }
    this.commitSnapshot(
      "question.custom-input",
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        drafts: Object.freeze(drafts),
      }),
    );
  }

  private commitSnapshot(
    operation: string,
    snapshot: QuestionQueueSnapshot,
  ): ControllerResult<QuestionQueueSnapshot> {
    const result = this.commit(snapshot);
    return result.ok ? result : failure({ ...result.error, operation });
  }

  private nextInstanceToken(seed?: string): string {
    return mintInstanceToken({
      prefix: "question",
      seed,
      generated: seed ?? safeTokenFactory(this.#state.instanceTokenFactory),
      namespace: this.#state.tokenNamespace,
      used: new Set<string>([
        ...this.snapshot.pending.map((request) => request.instanceToken),
        ...this.snapshot.history.map((entry) => entry.instanceToken),
      ]),
      nextSequence: () => {
        const sequence = this.#state.nextInstance;
        this.#state.nextInstance += 1n;
        return sequence;
      },
      maximumLength: MAX_QUESTION_TOKEN_LENGTH,
      sequenceError: "question instance token sequence exceeded its bound",
      uniquenessError: "question instance token source did not provide a unique token",
    });
  }

  private hasToken(token: string): boolean {
    return (
      this.snapshot.pending.some((request) => request.instanceToken === token) ||
      this.snapshot.history.some((entry) => entry.instanceToken === token)
    );
  }
}
