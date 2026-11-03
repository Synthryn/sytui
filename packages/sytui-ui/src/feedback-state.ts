import type { UISemantics, UIKey, UIStyle } from "@sytui/jsx";
import { mergeInteraction, mergeLayout } from "./component-helpers.ts";
import { DIALOG_SURFACE_CLASS_NAME } from "./dialog-style.ts";
import { UI_THEME_CLASS_NAMES } from "./theme.ts";
import type { ConfirmDialogSeverity, FeedbackTone } from "./feedback-model.ts";

export function feedbackStyle(
  style: UIStyle | undefined,
  disabled: boolean,
  focusable: boolean,
  narrow: boolean,
): UIStyle {
  return mergeInteraction(
    mergeLayout(style, {
      direction: style?.layout?.direction ?? "column",
      overflow: style?.layout?.overflow ?? "clip",
      ...(narrow && style?.layout?.width === undefined
        ? { width: { kind: "percent", basisPoints: 10_000 } }
        : {}),
    }),
    { disabled, focusable: focusable && !disabled },
  );
}

export function confirmationClassName(
  tone: FeedbackTone,
  loading: boolean,
  disabled: boolean,
  transparent: boolean,
): string {
  const border =
    tone === "danger" ? "border-danger" : tone === "success" ? "border-success" : "border-accent";
  return [
    transparent
      ? DIALOG_SURFACE_CLASS_NAME.split(" ")
          .filter((token) => !token.startsWith("bg-"))
          .join(" ")
      : DIALOG_SURFACE_CLASS_NAME,
    border,
    loading ? "dim" : undefined,
    !loading && disabled ? UI_THEME_CLASS_NAMES["ui-disabled"] : undefined,
  ]
    .filter((value): value is string => value !== undefined)
    .join(" ");
}

export function dialogStyle(
  style: UIStyle | undefined,
  disabled: boolean,
  narrow: boolean,
): UIStyle {
  return mergeInteraction(
    mergeLayout(style, {
      direction: style?.layout?.direction ?? "column",
      overflow: style?.layout?.overflow ?? "clip",
      ...(narrow ? { width: { kind: "percent", basisPoints: 10_000 } } : {}),
    }),
    { disabled, focusable: !disabled },
  );
}

export function confirmationActionStyle(narrow: boolean): UIStyle {
  return {
    layout: {
      direction: narrow ? "column" : "row",
      gap: 1,
      overflow: "clip",
      ...(narrow ? { width: { kind: "percent", basisPoints: 10_000 } } : {}),
    },
  };
}

export function feedbackSemantics(
  source: UISemantics | undefined,
  label: string,
  message: string,
  description: string | undefined,
  tone: FeedbackTone,
  disabled: boolean,
  role: "alert" | "status",
): UISemantics {
  return {
    ...source,
    role,
    name: source?.name ?? label,
    value: source?.value ?? message,
    ...(description === undefined && source?.description === undefined
      ? {}
      : { description: description ?? source?.description }),
    state: { ...source?.state, disabled },
    live:
      role === "alert"
        ? "assertive"
        : (source?.live ?? (tone === "danger" ? "assertive" : "polite")),
  };
}

export function dialogSemantics(
  source: UISemantics | undefined,
  label: string,
  description: string | undefined,
  invokerId: UIKey | null | undefined,
  disabled: boolean,
): UISemantics {
  const relationships = source?.relationships === undefined ? [] : [...source.relationships];
  if (
    invokerId !== undefined &&
    invokerId !== null &&
    !relationships.some((relationship) => String(relationship) === String(invokerId))
  ) {
    relationships.push(invokerId);
  }
  return {
    ...source,
    role: "dialog",
    name: source?.name ?? label,
    ...(description === undefined && source?.description === undefined
      ? {}
      : { description: description ?? source?.description }),
    ...(relationships.length === 0 ? {} : { relationships }),
    state: { ...source?.state, disabled },
  };
}

/** Alerts and toasts: a rounded, bordered card whose border carries the tone. */
const FEEDBACK_SURFACE_CLASS_NAME = "col p-1 bg-surface fg-text rounded-lg";
const FEEDBACK_TONE_BORDERS: Readonly<Record<FeedbackTone, string>> = Object.freeze({
  info: "border-accent",
  success: "border-success",
  warning: "border-warning",
  danger: "border-danger",
});

export function feedbackClassName(tone: FeedbackTone, loading: boolean, disabled: boolean): string {
  const surface = loading ? UI_THEME_CLASS_NAMES["ui-loading"] : FEEDBACK_SURFACE_CLASS_NAME;
  const toneBorder = loading ? undefined : FEEDBACK_TONE_BORDERS[tone];
  return [
    surface,
    toneBorder,
    !loading && disabled ? UI_THEME_CLASS_NAMES["ui-disabled"] : undefined,
  ]
    .filter((value): value is string => value !== undefined)
    .join(" ");
}

export function toneTextTone(tone: FeedbackTone): "accent" | "danger" | "success" {
  switch (tone) {
    case "success":
      return "success";
    case "danger":
      return "danger";
    case "warning":
    case "info":
      return "accent";
  }
}

export function toneForSeverity(severity: ConfirmDialogSeverity): FeedbackTone {
  switch (severity) {
    case "destructive":
      return "danger";
    case "permission":
      return "warning";
    case "reversible":
      return "info";
  }
}

export function defaultMessage(tone: FeedbackTone): string {
  return tone === "danger" ? "something went wrong" : "notification";
}
