import { canonicalActionId, isPlainRecord as isRecord } from "./queue-validation.ts";
import { invalidInput, type ControllerDispatch, type ControllerResult } from "./shared.ts";
import {
  MAX_QUESTION_ID_LENGTH,
  type QuestionAnswer,
  type QuestionAction,
  type QuestionActionKind,
  type QuestionCommandInput,
  type QuestionControllerInput,
  type QuestionQueueSnapshot,
  type QuestionRequestSnapshot,
} from "./question-snapshot.ts";
import { isBoundedToken } from "./question-validation.ts";
import { success, failure } from "../runtime/result.ts";

const QUESTION_COMMANDS: readonly QuestionCommandInput["commandId"][] = Object.freeze([
  "question.select",
  "question.reply",
  "question.cancel",
  "question.expire",
]);

export interface QuestionCommandHost {
  readonly snapshot: QuestionQueueSnapshot;
  reply(
    id: string,
    instanceToken: string | undefined,
    answers: readonly QuestionAnswer[],
  ): ControllerResult<QuestionQueueSnapshot>;
  cancel(id: string, instanceToken: string | undefined): ControllerResult<QuestionQueueSnapshot>;
  expire(id: string, instanceToken: string | undefined): ControllerResult<QuestionQueueSnapshot>;
  select(
    id: string,
    instanceToken: string | undefined,
    questionIndex: number | undefined,
    optionIndex: number | undefined,
  ): ControllerResult<QuestionQueueSnapshot>;
}

export function dispatchQuestionCommand(
  host: QuestionCommandHost,
  input: QuestionControllerInput,
): ControllerResult<ControllerDispatch<QuestionQueueSnapshot>> {
  if (!isQuestionCommandInput(input)) {
    return failure(
      invalidInput(
        "question.dispatch",
        isRecord(input) && typeof input.kind === "string" ? input.kind : "malformed",
        "a question command input",
      ),
    );
  }
  const id = input.text;
  if (id === undefined || id.length === 0 || id.length > MAX_QUESTION_ID_LENGTH) {
    return failure(invalidInput("question.dispatch", id ?? "missing", "a bounded request ID"));
  }
  if (input.instanceToken === undefined || !isBoundedToken(input.instanceToken)) {
    return failure(
      invalidInput(
        "question.dispatch",
        input.instanceToken ?? "missing",
        "the request instance token",
      ),
    );
  }
  const before = host.snapshot.revision;
  let result: ControllerResult<QuestionQueueSnapshot>;
  switch (input.commandId) {
    case "question.reply":
      if (input.answers === undefined) {
        return failure(
          invalidInput("question.dispatch", "missing", "bounded answers for question.reply"),
        );
      }
      result = host.reply(id, input.instanceToken, input.answers);
      break;
    case "question.cancel":
      result = host.cancel(id, input.instanceToken);
      break;
    case "question.expire":
      result = host.expire(id, input.instanceToken);
      break;
    case "question.select":
      result = host.select(id, input.instanceToken, input.questionIndex, input.optionIndex);
      break;
  }
  if (!result.ok) return result;
  return success(
    Object.freeze({
      commandId: input.commandId,
      changed: result.value.revision !== before,
      activated: true,
      snapshot: result.value,
    }),
  );
}

export function questionActionId(
  request: QuestionRequestSnapshot,
  kind: Exclude<QuestionActionKind, "select">,
): string {
  return `question:${request.id}:${kind}:${request.instanceToken}`;
}

export function questionOptionActionId(
  request: QuestionRequestSnapshot,
  questionIndex: number,
  optionIndex: number,
): string {
  return `question:${request.id}:select:${request.instanceToken}:${String(questionIndex)}:${String(optionIndex)}`;
}

export function questionActionForId(
  snapshot: QuestionQueueSnapshot,
  actionId: string,
): QuestionAction | undefined {
  for (const request of snapshot.pending) {
    const replyId = questionActionId(request, "reply");
    const cancelId = questionActionId(request, "cancel");
    const expireId = questionActionId(request, "expire");
    const canonicalReceived = canonicalActionId(actionId);
    if (
      canonicalReceived === canonicalActionId(replyId) ||
      actionId === `question:${request.id}:reply:${request.instanceToken}`
    ) {
      return Object.freeze({ id: request.id, instanceToken: request.instanceToken, kind: "reply" });
    }
    if (
      canonicalReceived === canonicalActionId(cancelId) ||
      actionId === `question:${request.id}:cancel:${request.instanceToken}`
    ) {
      return Object.freeze({
        id: request.id,
        instanceToken: request.instanceToken,
        kind: "cancel",
      });
    }
    if (
      canonicalReceived === canonicalActionId(expireId) ||
      actionId === `question:${request.id}:expire:${request.instanceToken}`
    ) {
      return Object.freeze({
        id: request.id,
        instanceToken: request.instanceToken,
        kind: "expire",
      });
    }
    for (let questionIndex = 0; questionIndex < request.questions.length; questionIndex += 1) {
      const prompt = request.questions[questionIndex];
      if (prompt === undefined) continue;
      for (let optionIndex = 0; optionIndex < prompt.options.length; optionIndex += 1) {
        const optionId = questionOptionActionId(request, questionIndex, optionIndex);
        const rawOptionId = `question:${request.id}:select:${request.instanceToken}:${String(questionIndex)}:${String(optionIndex)}`;
        if (canonicalReceived === canonicalActionId(optionId) || actionId === rawOptionId) {
          return Object.freeze({
            id: request.id,
            instanceToken: request.instanceToken,
            kind: "select",
            questionIndex,
            optionIndex,
          });
        }
      }
    }
  }
  return undefined;
}

function isQuestionCommandInput(input: QuestionControllerInput): input is QuestionCommandInput {
  return (
    isRecord(input) &&
    input.kind === "command" &&
    typeof input.commandId === "string" &&
    QUESTION_COMMANDS.some((command) => command === input.commandId)
  );
}
