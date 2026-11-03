import type { DialogController } from "@sytui/controllers";
import {
  Overlay as NativeOverlay,
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import { retainOverlayInvokerMetadata } from "@sytui/jsx/_internal/semantic-projection";

import { Button, Text } from "./controls.ts";
import { createActionBinding } from "./actions.ts";
import { mergeUIStyle } from "./component-helpers.ts";
import {
  closedOverlayStyle,
  dialogSemantics,
  invokerRelationshipGenerated,
  mergeDialogStyle,
} from "./dialog-style.ts";
import { applyPartStyleToChild, cleanProps } from "./component-utils.ts";
import type {
  CatalogueComponent,
  DialogPartStyles as BaseDialogPartStyles,
  UIPartStyle,
  UIPartStyles,
} from "./component-types.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
import { withModalBackdrop } from "./shell-render-helpers.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";

type DialogStyleParts = BaseDialogPartStyles &
  UIPartStyles<"overlay" | "title" | "description" | "close">;

export interface DialogProps extends UICommonProps {
  /** Accessible name used when `semantics.name` is not supplied. */
  readonly label?: string;
  /** Optional accessible description for the dialog surface. */
  readonly description?: string;
  /** Layer assigned to the overlay; modal is the safe default. */
  readonly layer?: "chrome" | "popover" | "modal" | "system";
  /** Explicitly choose modal or non-modal behavior without naming a layer. */
  readonly modal?: boolean;
  /** Adds the standard Escape/secondary-click dismissal binding. */
  readonly dismissible?: boolean;
  /** Override Escape and outside-click dismissal independently. */
  readonly closeOnEscape?: boolean;
  readonly closeOnOutsideClick?: boolean;
  readonly closeCommandId?: string;
  /** Whether the dialog is visible when no controller supplies lifecycle state. */
  readonly open?: boolean;
  /** Opt into a transparent surface; modal dialogs are opaque by default. */
  readonly transparent?: boolean;
  /** Terminal width used to make a narrow dialog a full-width sheet. */
  readonly columns?: number;
  /** Optional visible title part. */
  readonly title?: UIChild;
  /** Optional visible description part; `description` remains the accessible string shortcut. */
  readonly descriptionContent?: UIChild;
  /** Add a visible close action when supplied (or when dismissible is enabled). */
  readonly closeLabel?: string;
  /** Optional caller-owned close control; otherwise a Button is generated. */
  readonly close?: UIChild;
  readonly closeId?: UIKey;
  /** Node restored by a host after the dialog closes. */
  readonly invokerId?: UIKey;
  /** Optional headless dialog lifecycle state. */
  readonly controller?: DialogController;
  readonly partStyles?: DialogStyleParts;
}

/** The dialog recipe with its parts stacked tight: title, text and actions are one line each. */
const DIALOG_SURFACE_CLASS_NAME =
  mergeUIClassName(UI_THEME_CLASS_NAMES["ui-dialog"], "gap-0") ?? "";

/** Creates a modal-capable overlay with a stable dialog role. */
export const Dialog: CatalogueComponent<DialogProps> = (props: DialogProps): UIElement =>
  dialogSurface(props, DIALOG_SURFACE_CLASS_NAME);

/** The dialog overlay on a caller-chosen default surface; edge sheets use a flat panel. */
export function dialogSurface(props: DialogProps, surfaceClassName: string): UIElement {
  if (props.columns === undefined)
    return withResponsiveColumns(props, (resolvedProps) =>
      dialogSurface(resolvedProps, surfaceClassName),
    );
  const {
    children,
    label = "dialog",
    description,
    layer = "modal",
    modal,
    dismissible = false,
    closeOnEscape,
    closeOnOutsideClick,
    closeCommandId = "dialog.close",
    open = true,
    transparent = false,
    columns,
    title,
    descriptionContent,
    closeLabel,
    close,
    closeId,
    invokerId,
    controller,
    bindings,
    partStyles,
    ...rest
  } = props;
  if (!(controller?.snapshot.open ?? open)) {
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
  const resolvedLayer = resolveDialogLayer(layer, modal);
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  const rootPart = partStyles?.root ?? partStyles?.overlay;
  const rootStyle = mergeUIStyle(rest.style, rootPart?.style);
  const sourceDescription = description;
  const body = dialogBody({
    children,
    close,
    closeId,
    closeLabel,
    closeCommandId,
    description: descriptionContent ?? sourceDescription,
    label,
    partStyles,
    title,
    dismissible,
  });
  const controllerInvoker = controller?.snapshot.invokerId;
  const restorationTarget = controllerInvoker ?? invokerId;
  const generatedBindings = dialogBindings(
    closeCommandId,
    closeOnEscape ?? dismissible,
    closeOnOutsideClick ?? dismissible,
  );
  const overlay = NativeOverlay(
    cleanProps({
      ...rest,
      children: withModalBackdrop(body, resolvedLayer, partStyles?.backdrop),
      layer: resolvedLayer,
      className: mergeUIClassName(
        mergeUIClassName(
          rootStyle?.recipe === undefined && !transparent ? surfaceClassName : undefined,
          rest.className,
        ),
        rootPart?.className,
      ),
      style: mergeUIStyle(mergeDialogStyle(rest.style, narrow), rootPart?.style),
      semantics: dialogSemantics(rest.semantics, label, sourceDescription, restorationTarget),
      bindings: bindings ?? generatedBindings,
    }),
  );
  return restorationTarget === undefined || restorationTarget === null
    ? overlay
    : retainOverlayInvokerMetadata(overlay, {
        generatedRelationship: invokerRelationshipGenerated(rest.semantics, restorationTarget),
        invokerId: restorationTarget,
      });
}

function resolveDialogLayer(
  layer: NonNullable<DialogProps["layer"]>,
  modal: boolean | undefined,
): NonNullable<DialogProps["layer"]> {
  if (modal === undefined) return layer;
  if (modal) return "modal";
  return layer === "modal" ? "popover" : layer;
}

export function dialogBindings(
  commandId: string,
  closeOnEscape: boolean,
  closeOnOutsideClick: boolean,
  closeTitle = "close dialog",
): readonly ReturnType<typeof createActionBinding>[] | undefined {
  const bindings: ReturnType<typeof createActionBinding>[] = [];
  if (closeOnEscape || closeOnOutsideClick) {
    bindings.push(
      createActionBinding({
        commandId,
        title: closeTitle,
        keyboardRoutes: Object.freeze(closeOnEscape ? [{ keys: Object.freeze(["Escape"]) }] : []),
        pointerRoutes: Object.freeze(
          closeOnOutsideClick
            ? [{ gesture: "context" as const, button: "secondary" as const }]
            : [],
        ),
      }),
    );
  }
  return bindings.length === 0 ? undefined : Object.freeze(bindings);
}

interface DialogBodyOptions {
  readonly children: UIChild | undefined;
  readonly closeId: UIKey | undefined;
  readonly close: UIChild | undefined;
  readonly closeLabel: string | undefined;
  readonly closeCommandId: string;
  readonly description: UIChild | undefined;
  readonly dismissible: boolean;
  readonly label: string;
  readonly partStyles: DialogStyleParts | undefined;
  readonly title: UIChild | undefined;
}

function dialogBody(options: DialogBodyOptions): UIChild | undefined {
  const closeText =
    options.closeLabel ??
    (options.dismissible || options.partStyles?.close !== undefined
      ? `close ${options.label}`
      : undefined);
  const closePart =
    options.close === undefined
      ? closeText === undefined
        ? undefined
        : Button({
            ...(options.closeId === undefined ? {} : { id: options.closeId }),
            label: closeText,
            commandId: options.closeCommandId,
            ...(options.partStyles?.close === undefined
              ? {}
              : { partStyles: { root: options.partStyles.close } }),
            children: Text({ text: closeText }),
          })
      : applyPartStyleToChild(options.close, options.partStyles?.close);
  const hasNamedParts =
    options.title !== undefined ||
    options.description !== undefined ||
    closePart !== undefined ||
    options.partStyles?.title !== undefined ||
    options.partStyles?.description !== undefined ||
    options.partStyles?.close !== undefined;
  if (!hasNamedParts) return applyPartStyleToChild(options.children, options.partStyles?.content);

  const children: UIChild[] = [];
  if (options.title !== undefined) {
    children.push(
      dialogPart(options.title, options.partStyles?.title, "heading", `${options.label} title`),
    );
  }
  if (options.description !== undefined) {
    children.push(
      dialogPart(
        options.description,
        options.partStyles?.description,
        "region",
        `${options.label} description`,
      ),
    );
  }
  const content = applyPartStyleToChild(options.children, options.partStyles?.content);
  if (content !== undefined) children.push(content);
  if (closePart !== undefined) children.push(closePart);
  return children;
}

function dialogPart(
  children: UIChild,
  partStyle: UIPartStyle | undefined,
  role: "heading" | "region",
  name: string,
): UIElement {
  return NativeView(
    cleanProps({
      children,
      className: partStyle?.className,
      style: mergeUIStyle({ layout: { direction: "column", overflow: "clip" } }, partStyle?.style),
      semantics: { role, name },
    }),
  );
}
