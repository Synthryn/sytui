import type { CatalogueComponent } from "./component-types.ts";
import {
  Overlay as NativeOverlay,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
  type UIStyle,
  type UIChild,
} from "@sytui/jsx";
import { retainOverlayInvokerMetadata } from "@sytui/jsx/_internal/semantic-projection";
import { invokerRelationshipGenerated } from "./dialog-style.ts";
import { Button, Text } from "./controls.ts";
import { closedOverlayStyle, mergeUIStyle } from "./component-helpers.ts";
import { applyPartStyle, applyPartStyleToChild, cleanProps } from "./component-utils.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { boundedColumns, responsiveMode, suffixedId } from "./catalogue/shell-policy.ts";
import { withModalBackdrop } from "./shell-render-helpers.ts";
import { withResponsiveColumns } from "./responsive.ts";
import type {
  AlertProps,
  ConfirmDialogProps,
  DialogOverlayOptions,
  FeedbackChildrenOptions,
  FeedbackTone,
  ToastProps,
} from "./feedback-model.ts";
import { feedbackBindings } from "./feedback-actions.ts";
import {
  boundedDetails,
  boundedOptional,
  boundedText,
  MAX_FEEDBACK_LABEL,
  MAX_FEEDBACK_TEXT,
} from "./feedback-validation.ts";
import {
  confirmationActionStyle,
  confirmationClassName,
  defaultMessage,
  dialogSemantics,
  dialogStyle,
  feedbackClassName,
  feedbackSemantics,
  feedbackStyle,
  toneForSeverity,
  toneTextTone,
} from "./feedback-state.ts";

/** A bounded, live status surface with optional keyboard and pointer dismissal. */
export const Alert: CatalogueComponent<AlertProps> = (props: AlertProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Alert(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    label: sourceLabel,
    title,
    message: sourceMessage,
    description,
    tone = "info",
    columns,
    dismissible = false,
    dismissLabel,
    closeCommandId = "alert.dismiss",
    disabled = false,
    loading = false,
    partStyles,
    reducedMotion: _reducedMotion,
    bindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_FEEDBACK_LABEL, "alert");
  const message = boundedText(sourceMessage, MAX_FEEDBACK_TEXT, defaultMessage(tone));
  const alertTitle = boundedOptional(title, MAX_FEEDBACK_LABEL);
  const alertDescription = boundedOptional(description, MAX_FEEDBACK_TEXT);
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const unavailable = disabled || loading || rootStyle?.interaction?.disabled === true;
  const actions = feedbackBindings(
    bindings,
    dismissible,
    closeCommandId,
    boundedText(dismissLabel, MAX_FEEDBACK_LABEL, `dismiss ${label}`),
    unavailable,
  );
  return NativeView(
    cleanProps({
      ...rest,
      children: feedbackChildren({
        children,
        ownerId: rest.id,
        narrow,
        title: alertTitle,
        message,
        description: alertDescription,
        tone,
        loading,
        dismissible,
        dismissLabel,
        closeCommandId,
        unavailable,
        label,
        partStyles,
      }),
      className: mergeUIClassName(
        mergeUIClassName(
          rootStyle?.recipe === undefined
            ? feedbackClassName(tone, loading, unavailable)
            : undefined,
          sourceClassName,
        ),
        partStyles?.root?.className,
      ),
      label,
      style: feedbackStyle(rootStyle, unavailable, actions !== undefined, narrow),
      semantics: feedbackSemantics(
        rest.semantics,
        label,
        message,
        alertDescription,
        tone,
        unavailable,
        "alert",
      ),
      bindings: actions,
    }),
  );
};

/** A transient status overlay with the same bounded semantics as Alert. */
export const Toast: CatalogueComponent<ToastProps> = (props: ToastProps): UIElement => {
  return toastSurface(props, true);
};

/** Builds a Toast body for a containing surface without introducing another overlay root. */
export function toastBody(props: ToastProps): UIElement {
  return toastSurface(props, false);
}

function toastSurface(props: ToastProps, overlay: boolean): UIElement {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => toastSurface(resolvedProps, overlay));
  }
  const {
    children,
    className: sourceClassName,
    label: sourceLabel,
    title,
    message: sourceMessage,
    description,
    tone = "info",
    columns,
    open = true,
    layer = "system",
    dismissible = true,
    dismissLabel,
    closeCommandId = "toast.dismiss",
    disabled = false,
    loading = false,
    partStyles,
    reducedMotion: _reducedMotion,
    bindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_FEEDBACK_LABEL, "toast");
  const message = boundedText(sourceMessage, MAX_FEEDBACK_TEXT, defaultMessage(tone));
  const toastTitle = boundedOptional(title, MAX_FEEDBACK_LABEL);
  const toastDescription = boundedOptional(description, MAX_FEEDBACK_TEXT);
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const unavailable = disabled || loading || rootStyle?.interaction?.disabled === true;
  const actions = feedbackBindings(
    bindings,
    dismissible,
    closeCommandId,
    boundedText(dismissLabel, MAX_FEEDBACK_LABEL, `dismiss ${label}`),
    unavailable,
  );
  if (!open) {
    return NativeView(
      cleanProps({
        ...rest,
        children: undefined,
        style: closedOverlayStyle(),
      }),
    );
  }
  const content = feedbackChildren({
    children,
    ownerId: rest.id,
    narrow,
    title: toastTitle,
    message,
    description: toastDescription,
    tone,
    loading,
    dismissible,
    dismissLabel,
    closeCommandId,
    unavailable,
    label,
    partStyles,
  });
  const surfaceStyle = feedbackStyle(rootStyle, unavailable, actions !== undefined, narrow);
  const modal = overlay && layer === "modal";
  const surface = cleanProps({
    ...rest,
    children: toastSurfaceChildren(content, modal, surfaceStyle, rootStyle, overlay, layer),
    className: feedbackSurfaceClassName(
      rootStyle,
      sourceClassName,
      partStyles?.root?.className,
      tone,
      loading,
      unavailable,
    ),
    ...(overlay ? { layer } : {}),
    label,
    style: modal ? { ...surfaceStyle, layout: { ...surfaceStyle.layout, gap: 0 } } : surfaceStyle,
    semantics: feedbackSemantics(
      rest.semantics,
      label,
      message,
      toastDescription,
      tone,
      unavailable,
      "status",
    ),
    bindings: actions,
  });
  return overlay ? NativeOverlay(surface) : NativeView(surface);
}

function toastSurfaceChildren(
  content: readonly UIChild[],
  modal: boolean,
  surfaceStyle: UIStyle,
  sourceStyle: UIStyle | undefined,
  overlay: boolean,
  layer: ToastProps["layer"],
): UIChild | undefined {
  const body = modal
    ? NativeView({
        children: content,
        style: {
          layout: {
            direction: surfaceStyle.layout?.direction ?? "column",
            gap: sourceStyle?.layout?.gap ?? 0,
            overflow: surfaceStyle.layout?.overflow ?? "clip",
          },
        },
      })
    : content;
  return withModalBackdrop(body, overlay ? (layer ?? "system") : "system");
}

function feedbackSurfaceClassName(
  rootStyle: UIStyle | undefined,
  sourceClassName: UICommonProps["className"],
  partClassName: UICommonProps["className"],
  tone: FeedbackTone,
  loading: boolean,
  unavailable: boolean,
): UICommonProps["className"] {
  return mergeUIClassName(
    mergeUIClassName(
      rootStyle?.recipe === undefined ? feedbackClassName(tone, loading, unavailable) : undefined,
      sourceClassName,
    ),
    partClassName,
  );
}

/** A modal confirmation with explicit action state and invoker restoration metadata. */
export const ConfirmDialog: CatalogueComponent<ConfirmDialogProps> = (
  props: ConfirmDialogProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => ConfirmDialog(resolvedProps));
  }
  const {
    children,
    label: sourceLabel,
    title: sourceTitle,
    message: sourceMessage,
    description,
    details,
    tone: sourceTone,
    severity = "reversible",
    open = false,
    transparent: sourceTransparent,
    columns,
    controller,
    invokerId,
    layer = "modal",
    dismissible = true,
    disabled = false,
    loading = false,
    confirmDisabled = false,
    cancelDisabled = false,
    confirmLabel: sourceConfirmLabel,
    cancelLabel: sourceCancelLabel,
    dismissLabel,
    confirmCommandId = "confirm-dialog.confirm",
    cancelCommandId = "confirm-dialog.cancel",
    closeCommandId = cancelCommandId,
    confirmId,
    cancelId,
    defaultAction = "cancel",
    bindings,
    id,
    semantics: sourceSemantics,
    style: sourceStyle,
    ...rest
  } = props;
  const transparent = sourceTransparent === true;
  const label = boundedText(sourceLabel, MAX_FEEDBACK_LABEL, "confirmation");
  const title = boundedText(sourceTitle, MAX_FEEDBACK_LABEL, label);
  const message = boundedText(sourceMessage, MAX_FEEDBACK_TEXT, "are you sure?");
  const dialogDescription = boundedOptional(description, MAX_FEEDBACK_TEXT);
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  const tone = sourceTone ?? toneForSeverity(severity);
  const unavailable = disabled || loading || sourceStyle?.interaction?.disabled === true;
  const confirmUnavailable = unavailable || confirmDisabled;
  const cancelUnavailable = unavailable || cancelDisabled;
  const confirmText = boundedText(sourceConfirmLabel, MAX_FEEDBACK_LABEL, "confirm");
  const cancelText = boundedText(sourceCancelLabel, MAX_FEEDBACK_LABEL, "cancel");
  const rootBindings = feedbackBindings(
    bindings,
    dismissible,
    closeCommandId,
    boundedText(dismissLabel, MAX_FEEDBACK_LABEL, `cancel ${label}`),
    unavailable,
  );
  const controllerInvoker = controller?.snapshot.invokerId;
  const restorationTarget = controllerInvoker ?? invokerId;
  const semantics = dialogSemantics(
    sourceSemantics,
    label,
    dialogDescription,
    restorationTarget,
    unavailable,
  );
  // The text lines stack tight; the blank row is kept between them and the actions.
  const bodyChildren: UIChild[] = [
    confirmationText({ title, tone, message, details, dialogDescription, loading, children }),
  ];
  bodyChildren.push(
    NativeView({
      children: [
        Button({
          ...(confirmId === undefined ? {} : { id: confirmId }),
          label: confirmText,
          variant: severity === "destructive" ? "danger" : "primary",
          commandId: confirmCommandId,
          disabled: confirmUnavailable,
          semantics: { role: "button", state: { selected: defaultAction === "confirm" } },
          children: Text({ text: confirmText }),
        }),
        Button({
          ...(cancelId === undefined ? {} : { id: cancelId }),
          label: cancelText,
          commandId: cancelCommandId,
          disabled: cancelUnavailable,
          semantics: { role: "button", state: { selected: defaultAction === "cancel" } },
          children: Text({ text: cancelText }),
        }),
      ],
      style: confirmationActionStyle(narrow),
    }),
  );

  const overlay = dialogOverlay({
    ...rest,
    ...(id === undefined ? {} : { id }),
    children: NativeView({
      children: bodyChildren,
      style: { layout: { direction: "column", gap: 1, overflow: "clip" } },
    }),
    label,
    layer,
    open,
    controller,
    rootBindings,
    dialogSemantics: semantics,
    dialogStyle: dialogStyle(sourceStyle, unavailable, narrow),
    surfaceClassName: confirmationClassName(tone, loading, unavailable, transparent),
  });
  return confirmationInvoker(overlay, restorationTarget, sourceSemantics);
};

/** The title, message, details and caller content of a confirmation, one line each. */
function confirmationText(options: {
  readonly title: string;
  readonly tone: FeedbackTone;
  readonly message: string;
  readonly details: ConfirmDialogProps["details"];
  readonly dialogDescription: string | undefined;
  readonly loading: boolean;
  readonly children: UIChild | undefined;
}): UIElement {
  const lines: UIChild[] = [
    Text({ text: options.title, tone: toneTextTone(options.tone), weight: "bold" }),
    Text({ text: options.message }),
  ];
  for (const detail of boundedDetails(options.details))
    lines.push(Text({ text: detail, tone: "muted" }));
  if (options.dialogDescription !== undefined)
    lines.push(Text({ text: options.dialogDescription, tone: "muted" }));
  if (options.loading) lines.push(Text({ text: "loading...", tone: "muted" }));
  if (options.children !== undefined) lines.push(options.children);
  return NativeView({ children: lines, style: { layout: { direction: "column", gap: 0 } } });
}

function confirmationInvoker(
  overlay: UIElement,
  invokerId: UIKey | null | undefined,
  sourceSemantics: UISemantics | undefined,
): UIElement {
  return overlay.kind !== "overlay" || invokerId === undefined || invokerId === null
    ? overlay
    : retainOverlayInvokerMetadata(overlay, {
        generatedRelationship: invokerRelationshipGenerated(sourceSemantics, invokerId),
        invokerId,
      });
}

function dialogOverlay(options: DialogOverlayOptions): UIElement {
  const {
    children,
    controller,
    dialogSemantics: semantics,
    dialogStyle: style,
    surfaceClassName,
    layer,
    label,
    open,
    rootBindings: bindings,
    ...rest
  } = options;
  const isOpen = controller?.snapshot.open ?? open;
  if (!isOpen) {
    return NativeView(
      cleanProps({
        ...rest,
        children: undefined,
        semantics: undefined,
        bindings: undefined,
        style: closedOverlayStyle(),
      }),
    );
  }
  return NativeOverlay(
    cleanProps({
      ...rest,
      children: withModalBackdrop(children, layer),
      className: mergeUIClassName(
        style.recipe === undefined
          ? (surfaceClassName ?? UI_THEME_CLASS_NAMES["ui-dialog"])
          : undefined,
        rest.className,
      ),
      label,
      layer,
      style,
      semantics,
      bindings,
    }),
  );
}

function feedbackChildren(options: FeedbackChildrenOptions): UIChild[] {
  const content: UIChild[] = [];
  if (options.title !== undefined)
    content.push(
      applyPartStyle(
        Text({
          text: options.title,
          tone: toneTextTone(options.tone),
          ...(options.tone === "warning" ? { className: "fg-warning" } : {}),
        }),
        options.partStyles?.title,
      ),
    );
  content.push(applyPartStyle(Text({ text: options.message }), options.partStyles?.message));
  if (options.description !== undefined)
    content.push(
      applyPartStyle(
        Text({ text: options.description, tone: "muted" }),
        options.partStyles?.description,
      ),
    );
  if (options.loading) content.push(Text({ text: "loading...", tone: "muted" }));
  if (options.children !== undefined) {
    const child = applyPartStyleToChild(options.children, options.partStyles?.content);
    if (child !== undefined) content.push(child);
  }
  if (options.dismissible) {
    const label = boundedText(options.dismissLabel, MAX_FEEDBACK_LABEL, `dismiss ${options.label}`);
    content.push(
      applyPartStyle(
        Button({
          ...(options.ownerId === undefined ? {} : { id: suffixedId(options.ownerId, "dismiss") }),
          label,
          commandId: options.closeCommandId,
          disabled: options.unavailable,
          // Beside text the dismiss action hugs its label; narrow layouts keep it full width.
          ...(options.narrow ? {} : { className: "w-auto" }),
          ...(options.narrow
            ? {
                style: {
                  layout: {
                    width: { kind: "percent" as const, basisPoints: 10_000 },
                    overflow: "clip" as const,
                  },
                },
              }
            : {}),
          ...(options.ownerId === undefined
            ? {}
            : { semantics: { role: "button", relationships: [options.ownerId] } }),
          children: Text({ text: label }),
        }),
        options.partStyles?.dismiss,
      ),
    );
  }
  return content;
}
