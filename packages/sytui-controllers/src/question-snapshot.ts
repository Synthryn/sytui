import type { ControllerInput, ControllerSnapshot } from "./shared.ts";

/** A bounded option that can be selected for one question prompt. */
export interface QuestionOption {
  readonly label: string;
  readonly description?: string;
  readonly recommended?: boolean;
}

/** One prompt in a question request. */
export interface QuestionPrompt {
  readonly question: string;
  readonly header?: string;
  readonly options: readonly QuestionOption[];
  readonly multiple?: boolean;
  /** Custom text answers are accepted by default. */
  readonly custom?: boolean;
}

/** A model-facing request, independent of sessions, transports, or storage. */
export interface QuestionRequest {
  readonly id: string;
  readonly title?: string;
  readonly questions: readonly QuestionPrompt[];
  /** Optional caller seed; the queue mints the effective instance identity. */
  readonly instanceToken?: string;
}

export interface QuestionRequestSnapshot extends QuestionRequest {
  readonly instanceToken: string;
  readonly questions: readonly QuestionPromptSnapshot[];
}

export interface QuestionPromptSnapshot extends QuestionPrompt {
  readonly header: string;
  readonly multiple: boolean;
  readonly custom: boolean;
  readonly options: readonly QuestionOption[];
}

/** Answers are ordered by prompt and may contain several labels for a multi-select prompt. */
export type QuestionAnswer = readonly string[];

export type QuestionResolution = "replied" | "cancelled" | "expired";

export interface QuestionHistoryEntry extends QuestionRequestSnapshot {
  readonly answers: readonly QuestionAnswer[];
  readonly resolution: QuestionResolution;
  readonly revision: bigint;
}

/** Bounded, unresolved answers selected while a request is being composed. */
export interface QuestionDraft {
  readonly id: string;
  readonly instanceToken: string;
  readonly answers: readonly QuestionAnswer[];
}

/** Backwards-friendly name for consumers that call resolved entries records. */
export type QuestionRecord = QuestionHistoryEntry;

export interface QuestionQueueOptions {
  readonly pending?: readonly QuestionRequest[];
  readonly history?: readonly QuestionHistoryEntry[];
  readonly maxPending?: number;
  readonly maxHistory?: number;
  /** Deterministic token source for tests or a persisted workflow boundary. */
  readonly instanceTokenFactory?: () => string;
}

export interface QuestionQueueSnapshot extends ControllerSnapshot {
  readonly kind: "question-queue";
  readonly pending: readonly QuestionRequestSnapshot[];
  readonly history: readonly QuestionHistoryEntry[];
  readonly maxPending: number;
  readonly maxHistory: number;
  readonly drafts: readonly QuestionDraft[];
}

export type QuestionActionKind = "select" | "reply" | "cancel" | "expire";

export interface QuestionAction {
  readonly id: string;
  readonly instanceToken: string;
  readonly kind: QuestionActionKind;
  readonly questionIndex?: number;
  readonly optionIndex?: number;
}

export type QuestionCommandId =
  | "question.select"
  | "question.reply"
  | "question.cancel"
  | "question.expire";

export type QuestionCommandInput = Readonly<{
  readonly kind: "command";
  readonly commandId: QuestionCommandId;
  readonly text?: string;
  readonly instanceToken?: string;
  readonly answers?: readonly QuestionAnswer[];
  readonly index?: number;
  readonly questionIndex?: number;
  readonly optionIndex?: number;
}>;

/** Adds answer payloads to the framework input only at this controller boundary. */
export type QuestionControllerInput = ControllerInput | QuestionCommandInput;

export const MAX_QUESTION_PENDING = 256;
export const MAX_QUESTION_HISTORY = 4_096;
export const MAX_QUESTION_COUNT = 4;
export const MIN_QUESTION_OPTIONS = 2;
export const MAX_QUESTION_OPTIONS = 4;
export const MAX_QUESTION_ANSWERS = 16;
export const MAX_QUESTION_ID_LENGTH = 256;
export const MAX_QUESTION_TOKEN_LENGTH = 256;
export const MAX_QUESTION_TEXT_LENGTH = 8_192;
export const MAX_QUESTION_HEADER_LENGTH = 64;
