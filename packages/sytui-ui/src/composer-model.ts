import type { ComposerPartStyles } from "./component-types.ts";
import type { UIChild, UICommonProps, UIKey, UIKeyboardRoute } from "@sytui/jsx";
import type { UnicodeProfileId } from "@sytui/core";
import type { TextInputController } from "@sytui/controllers";

export const DEFAULT_COMPOSER_COLUMNS = 80;
export const DEFAULT_COMPOSER_HEIGHT = 1;
export const MAX_COMPOSER_LABEL_LENGTH = 4_096;
export const MAX_COMPOSER_MESSAGE_LENGTH = 16_384;
export const MAX_COMPOSER_TOOL_DETAIL_LENGTH = 4_096;
export const MAX_COMPOSER_TOOLS = 256;

export type ComposerStatus = "idle" | "loading" | "error" | "success";

export type ComposerToolStatus = "queued" | "running" | "success" | "error" | "cancelled";

export interface ComposerTool {
  readonly id: UIKey;
  readonly label: string;
  readonly status: ComposerToolStatus;
  readonly detail?: string;
}

export type ComposerToolState = ComposerTool;

export interface ComposerProps extends UICommonProps {
  readonly label?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly controller?: TextInputController;
  readonly disabled?: boolean;
  /** Disables submission while keeping the cancel action available. */
  readonly loading?: boolean;
  readonly status?: ComposerStatus;
  readonly statusMessage?: string;
  /** Alias for statusMessage when a caller already has a generic message field. */
  readonly message?: string;
  readonly error?: string;
  readonly columns?: number;
  /** Unicode width profile used for text-first tool rows. */
  readonly unicodeProfile?: UnicodeProfileId;
  readonly height?: number;
  readonly submitLabel?: string;
  readonly cancelLabel?: string;
  readonly submitCommandId?: string;
  readonly cancelCommandId?: string;
  /**
   * Replaces the focused editor's submit keyboard routes. Omitted keeps
   * Control+Enter; an empty list removes keyboard submission. The send button
   * and the single submit command are unchanged.
   */
  readonly submitKeyboardRoutes?: readonly UIKeyboardRoute[];
  readonly showCancel?: boolean;
  readonly tools?: readonly ComposerTool[];
  /** Alias for tools for callers that model tool rows as state records. */
  readonly toolStates?: readonly ComposerToolState[];
  readonly toolLabel?: string;
  /** Optional one-row content slot adjacent to the editor and action rail. */
  readonly attachments?: UIChild;
  /** Caller-owned visual styles for the bounded Composer surfaces. */
  readonly partStyles?: ComposerPartStyles;
}
