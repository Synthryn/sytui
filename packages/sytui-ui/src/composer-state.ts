import { boundedColumns } from "./catalogue/shell-policy.ts";
import {
  DEFAULT_COMPOSER_COLUMNS,
  MAX_COMPOSER_LABEL_LENGTH,
  MAX_COMPOSER_MESSAGE_LENGTH,
  type ComposerProps,
  type ComposerStatus,
  type ComposerTool,
} from "./composer-model.ts";
import {
  boundedHeight,
  boundedOptional,
  boundedText,
  boundedTools,
  compactHeight,
} from "./composer-validation.ts";

type ComposerStateInput = Pick<
  ComposerProps,
  | "label"
  | "columns"
  | "height"
  | "error"
  | "status"
  | "statusMessage"
  | "message"
  | "loading"
  | "tools"
  | "toolStates"
  | "disabled"
  | "value"
  | "controller"
>;

export interface ComposerState {
  readonly label: string;
  readonly columns: number;
  readonly height: number;
  readonly statusMessage: string | undefined;
  readonly error: string | undefined;
  readonly isLoading: boolean;
  readonly effectiveStatus: ComposerStatus;
  readonly tools: readonly ComposerTool[];
  readonly submitDisabled: boolean;
}

export function composerState(props: ComposerStateInput): ComposerState {
  const label = boundedText(props.label, MAX_COMPOSER_LABEL_LENGTH, "composer");
  const columns = boundedColumns(props.columns ?? DEFAULT_COMPOSER_COLUMNS);
  const height = boundedHeight(
    props.height ?? compactHeight(props.value, props.controller?.snapshot.value),
  );
  const safeStatus =
    props.error === undefined || props.error.trim().length === 0
      ? props.status === undefined
        ? "idle"
        : props.status
      : "error";
  const statusMessage = boundedOptional(
    props.statusMessage ?? props.message,
    MAX_COMPOSER_MESSAGE_LENGTH,
  );
  const error = boundedOptional(props.error, MAX_COMPOSER_MESSAGE_LENGTH);
  const isLoading = (props.loading ?? false) || safeStatus === "loading";
  const effectiveStatus = isLoading ? "loading" : safeStatus;
  const submitDisabled = (props.disabled ?? false) || isLoading;
  const tools = boundedTools(props.tools ?? props.toolStates);
  return {
    label,
    columns,
    height,
    statusMessage,
    error,
    isLoading,
    effectiveStatus,
    tools,
    submitDisabled,
  };
}
