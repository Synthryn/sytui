import type { UICommonProps, UIKey, UISemantics, UIStyle, UIChild } from "@sytui/jsx";
import type { DialogController } from "@sytui/controllers";
import type { UIPartStyles } from "./component-types.ts";

/** Semantic tones shared by transient and persistent feedback surfaces. */
export type FeedbackTone = "info" | "success" | "warning" | "danger";

/** Caller-owned overrides for the stable pieces of a feedback surface. */
export type FeedbackPartStyles = UIPartStyles<
  "root" | "content" | "title" | "message" | "description" | "dismiss"
>;
export type AlertPartStyles = FeedbackPartStyles;
export type ToastPartStyles = FeedbackPartStyles;

export interface AlertProps extends UICommonProps {
  readonly label?: string;
  readonly title?: string;
  readonly message?: string;
  readonly description?: string;
  readonly tone?: FeedbackTone;
  /** Terminal width used to give compact feedback a full-width action row. */
  readonly columns?: number;
  readonly dismissible?: boolean;
  readonly dismissLabel?: string;
  readonly closeCommandId?: string;
  readonly disabled?: boolean;
  /** Loading feedback remains visible but does not accept dismissal. */
  readonly loading?: boolean;
  /** Overrides the root and generated feedback parts without changing behavior. */
  readonly partStyles?: FeedbackPartStyles;
  /** Host presentation hint; reduced motion never suppresses live feedback. */
  readonly reducedMotion?: boolean;
}

export interface ToastProps extends AlertProps {
  /** Toasts are visible by default; callers can keep them mounted while closed. */
  readonly open?: boolean;
  readonly layer?: "chrome" | "popover" | "modal" | "system";
  /** Owner-relative leading placement in cells. */
  readonly placementColumn?: number;
  /** Owner-relative leading placement in cells. */
  readonly placementRow?: number;
  /** Owner-relative trailing placement in cells. */
  readonly placementRight?: number;
  /** Owner-relative trailing placement in cells. */
  readonly placementBottom?: number;
}

export type ConfirmDialogAction = "confirm" | "cancel";
export type ConfirmDialogSeverity = "reversible" | "destructive" | "permission";

export interface ConfirmDialogProps extends UICommonProps {
  readonly label?: string;
  readonly title?: string;
  readonly message?: string;
  readonly description?: string;
  readonly details?: string | readonly string[];
  readonly tone?: FeedbackTone;
  readonly severity?: ConfirmDialogSeverity;
  readonly open?: boolean;
  /** Opt into a transparent surface; confirmation dialogs are opaque by default. */
  readonly transparent?: boolean;
  /** Terminal width used to stack confirmation actions on compact surfaces. */
  readonly columns?: number;
  readonly controller?: DialogController;
  /** The node that receives focus after this modal closes. */
  readonly invokerId?: UIKey;
  readonly layer?: "chrome" | "popover" | "modal" | "system";
  readonly dismissible?: boolean;
  readonly disabled?: boolean;
  /** A pending confirmation disables both actions and Escape dismissal. */
  readonly loading?: boolean;
  readonly confirmDisabled?: boolean;
  readonly cancelDisabled?: boolean;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly dismissLabel?: string;
  readonly confirmCommandId?: string;
  readonly cancelCommandId?: string;
  readonly closeCommandId?: string;
  readonly confirmId?: UIKey;
  readonly cancelId?: UIKey;
  readonly defaultAction?: ConfirmDialogAction;
}

export interface DialogOverlayOptions extends UICommonProps {
  readonly label: string;
  readonly layer: "chrome" | "popover" | "modal" | "system";
  readonly open: boolean;
  readonly controller: DialogController | undefined;
  readonly rootBindings: AlertProps["bindings"];
  readonly dialogSemantics: UISemantics;
  readonly dialogStyle: UIStyle;
  /** Utility defaults are omitted when the caller selects a custom recipe. */
  readonly surfaceClassName?: string;
}

export interface FeedbackChildrenOptions {
  readonly children: UIChild | undefined;
  readonly ownerId: UIKey | undefined;
  readonly narrow: boolean;
  readonly title: string | undefined;
  readonly message: string;
  readonly description: string | undefined;
  readonly tone: FeedbackTone;
  readonly loading: boolean;
  readonly dismissible: boolean;
  readonly dismissLabel: string | undefined;
  readonly closeCommandId: string;
  readonly unavailable: boolean;
  readonly label: string;
  readonly partStyles: FeedbackPartStyles | undefined;
}
