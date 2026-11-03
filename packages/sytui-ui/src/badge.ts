import {
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import {
  cells,
  disableBindings,
  mergeUIStyle,
  mergeInteraction,
  mergeLayout,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import {
  actionBindings,
  applyPartStyle,
  applyPartStyleToChild,
  cleanProps,
} from "./component-utils.ts";
import type { CatalogueComponent, UIPartStyles } from "./component-types.ts";
import { Button, Text } from "./controls.ts";
import { mergeUIClassName } from "./theme.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
import { boundedText } from "./catalogue-phase2-shared.ts";

export const MAX_BADGE_LABEL_LENGTH = 4_096;
export const MAX_BADGE_COUNT = 1_000_000;
export const DEFAULT_BADGE_MAX_COUNT = 99;

export type BadgeStatus = "default" | "accent" | "info" | "success" | "warning" | "danger";
export type BadgeVariant = "text" | "count" | "status" | BadgeStatus;
export type BadgePartStyles = UIPartStyles<"root" | "icon" | "label" | "count" | "remove">;

/** A compact status/count pill with optional, caller-routed actions. */
export interface BadgeProps extends UICommonProps {
  readonly label?: string;
  readonly count?: number | bigint;
  /** Maximum count shown before the bounded `+` overflow marker. */
  readonly maxCount?: number;
  readonly tone?: "default" | "accent" | "success" | "warning" | "danger";
  /** Alias for status-oriented callers; `tone` takes precedence. */
  readonly status?: BadgeStatus;
  /** Select a text, count, or status presentation without owning state. */
  readonly variant?: BadgeVariant;
  /** Caller-owned status marker; defaults to a plain ASCII cue for status tones. */
  readonly icon?: UIChild;
  readonly actionCommandId?: string;
  readonly actionLabel?: string;
  readonly actionId?: UIKey;
  readonly removeCommandId?: string;
  readonly removeLabel?: string;
  readonly removeBindings?: UICommonProps["bindings"];
  readonly removeActionId?: UIKey;
  readonly removable?: boolean;
  readonly disabled?: boolean;
  /** Make a non-actionable badge reachable by the host focus model. */
  readonly focusable?: boolean;
  readonly focused?: boolean;
  readonly noColor?: boolean;
  readonly columns?: number;
  readonly partStyles?: BadgePartStyles;
}

export const Badge: CatalogueComponent<BadgeProps> = (props: BadgeProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Badge(resolvedProps));
  }
  return badgeSurface(props);
};

interface BadgeRenderModel {
  readonly children: UIChild[];
  readonly className: string | undefined;
  readonly focusable: boolean;
  readonly label: string;
  readonly rootBindings: UICommonProps["bindings"];
  readonly rootRole: "button" | "status";
  readonly rootStyle: UICommonProps["style"] | undefined;
  readonly semantics: UICommonProps["semantics"];
  readonly unavailable: boolean;
  readonly rest: Readonly<Record<string, unknown>>;
}

function badgeSurface(props: BadgeProps): UIElement {
  const model = badgeRenderModel(props);
  return NativeView(
    cleanProps({
      ...model.rest,
      children: model.children,
      className: model.className,
      label: model.label,
      style: mergeInteraction(
        mergeLayout(model.rootStyle, {
          direction: "row",
          height: model.rootStyle?.layout?.height ?? cells(1),
          overflow: model.rootStyle?.layout?.overflow ?? "clip",
        }),
        { disabled: model.unavailable, focusable: model.focusable },
      ),
      semantics: model.semantics,
      bindings: model.unavailable ? disableBindings(model.rootBindings) : model.rootBindings,
    }),
  );
}

function badgeRenderModel(props: BadgeProps): BadgeRenderModel {
  const {
    children,
    className: sourceClassName,
    label: sourceLabel = "badge",
    count,
    maxCount = DEFAULT_BADGE_MAX_COUNT,
    tone: sourceTone,
    status,
    variant,
    icon,
    actionCommandId,
    actionLabel: sourceActionLabel,
    actionId,
    removeCommandId,
    removeLabel: sourceRemoveLabel,
    removeBindings,
    removeActionId,
    removable: sourceRemovable = false,
    disabled = false,
    focusable: sourceFocusable = false,
    focused = false,
    noColor = false,
    columns,
    partStyles,
    ...rest
  } = props;
  void columns;
  const tone = badgeTone(sourceTone, status, variant);
  const label = boundedText(sourceLabel, MAX_BADGE_LABEL_LENGTH, "badge");
  const presentation = badgePresentation({ count, maxCount, noColor, status, tone, variant });
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const interaction = badgeInteraction({
    actionCommandId,
    bindings: rest.bindings,
    disabled,
    focused,
    focusable: sourceFocusable,
    removeCommandId,
    removable: sourceRemovable,
    rootStyle,
    semantics: rest.semantics,
    id: rest.id,
  });
  const actionLabel = boundedText(sourceActionLabel, MAX_BADGE_LABEL_LENGTH, label);
  const removeLabel = boundedText(sourceRemoveLabel, MAX_BADGE_LABEL_LENGTH, `remove ${label}`);
  return {
    children: badgeContent({
      toneClassName: noColor ? undefined : badgeToneClassName(tone),
      children,
      countText: presentation.countText,
      icon,
      defaultIcon: presentation.defaultIcon,
      label,
      partStyles,
      removable: interaction.removable,
      removeActionId,
      removeBindings,
      removeCommandId,
      removeId: interaction.removeId,
      removeLabel,
      unavailable: interaction.unavailable,
    }),
    className: mergeUIClassName(
      mergeUIClassName(badgeClassNameFor(tone, rootStyle, noColor), sourceClassName),
      partStyles?.root?.className,
    ),
    focusable: interaction.focusable,
    label,
    rootBindings: badgeRootBindings({
      actionCommandId,
      actionId,
      actionLabel,
      bindings: rest.bindings,
      unavailable: interaction.unavailable,
    }),
    rootRole: interaction.rootRole,
    rootStyle,
    semantics: withRole(
      withRelationships(
        {
          ...rest.semantics,
          value: rest.semantics?.value ?? presentation.countText ?? label,
          state: { ...rest.semantics?.state, disabled: interaction.unavailable },
        },
        interaction.removeId === undefined ? [] : [interaction.removeId],
      ),
      interaction.rootRole,
      label,
    ),
    unavailable: interaction.unavailable,
    rest,
  };
}

function badgePresentation(options: {
  readonly count: number | bigint | undefined;
  readonly maxCount: number;
  readonly noColor: boolean;
  readonly status: BadgeStatus | undefined;
  readonly tone: NonNullable<BadgeProps["tone"]>;
  readonly variant: BadgeVariant | undefined;
}): { readonly countText: string | undefined; readonly defaultIcon: string | undefined } {
  const countText =
    options.count === undefined || options.variant === "text"
      ? undefined
      : badgeCount(options.count, options.maxCount);
  const showStatusCue =
    options.noColor ||
    options.variant === "status" ||
    options.status !== undefined ||
    options.tone !== "default";
  return { countText, defaultIcon: showStatusCue ? badgeMarker(options.tone) : undefined };
}

function badgeInteraction(options: {
  readonly actionCommandId: string | undefined;
  readonly bindings: UICommonProps["bindings"];
  readonly disabled: boolean;
  readonly focused: boolean;
  readonly focusable: boolean;
  readonly removeCommandId: string | undefined;
  readonly removable: boolean;
  readonly rootStyle: UICommonProps["style"] | undefined;
  readonly semantics: UICommonProps["semantics"];
  readonly id: UIKey | undefined;
}): {
  readonly focusable: boolean;
  readonly removable: boolean;
  readonly removeId: UIKey | undefined;
  readonly rootRole: "button" | "status";
  readonly unavailable: boolean;
} {
  const unavailable =
    options.disabled ||
    options.rootStyle?.interaction?.disabled === true ||
    options.semantics?.state?.disabled === true;
  const removable = options.removable || options.removeCommandId !== undefined;
  const action = options.actionCommandId !== undefined || options.bindings !== undefined;
  return {
    focusable: (options.focusable || options.focused || action) && !unavailable,
    removable,
    removeId: removable ? suffixedId(options.id, "remove") : undefined,
    rootRole: action ? "button" : "status",
    unavailable,
  };
}

/**
 * The pill is a flat tag: a rounded one-row surface behind coloured text makes the
 * renderer draw that text twice, so the tag stays square on both routes.
 * The tone colours the label text itself. A foreground inherited from a rounded
 * one-row surface makes the renderer draw the text twice, so it is not set on the root.
 */
function badgeToneClassName(tone: NonNullable<BadgeProps["tone"]>): string | undefined {
  return tone === "default" ? undefined : `fg-${tone}`;
}

function badgeContent(options: {
  readonly toneClassName: string | undefined;
  readonly children: UIChild | undefined;
  readonly countText: string | undefined;
  readonly defaultIcon: string | undefined;
  readonly icon: UIChild | undefined;
  readonly label: string;
  readonly partStyles: BadgePartStyles | undefined;
  readonly removable: boolean;
  readonly removeActionId: UIKey | undefined;
  readonly removeBindings: UICommonProps["bindings"];
  readonly removeCommandId: string | undefined;
  readonly removeId: UIKey | undefined;
  readonly removeLabel: string;
  readonly unavailable: boolean;
}): UIChild[] {
  // Side padding utilities are not honoured by the native layout, so the pill's
  // horizontal inset is one space cell on each side of the content.
  const content: UIChild[] = [Text({ text: " " })];
  if (options.icon !== undefined || options.defaultIcon !== undefined) {
    const iconChild =
      options.icon === undefined
        ? applyPartStyle(
            Text({ text: `${options.defaultIcon ?? ""} `, className: options.toneClassName }),
            options.partStyles?.icon,
          )
        : applyPartStyleToChild(options.icon, options.partStyles?.icon);
    if (iconChild !== undefined) content.push(iconChild);
    if (options.icon !== undefined) content.push(Text({ text: " " }));
  }
  content.push(
    options.children === undefined
      ? applyPartStyle(
          Text({ text: options.label, className: options.toneClassName }),
          options.partStyles?.label,
        )
      : options.children,
  );
  if (options.countText !== undefined) {
    content.push(
      applyPartStyle(
        Text({ text: ` (${options.countText})`, className: options.toneClassName }),
        options.partStyles?.count,
      ),
    );
  }
  if (options.removable) {
    content.push(Text({ text: " " }));
    content.push(
      badgeRemoveButton({
        actionId: options.removeActionId,
        bindings: options.removeBindings,
        commandId: options.removeCommandId ?? "badge.remove",
        disabled: options.unavailable,
        id: options.removeId,
        label: options.removeLabel,
        partStyle: options.partStyles?.remove,
      }),
    );
  }
  if (!options.removable) content.push(Text({ text: " " }));
  return content;
}

function badgeRootBindings(options: {
  readonly actionCommandId: string | undefined;
  readonly actionId: UIKey | undefined;
  readonly actionLabel: string;
  readonly bindings: UICommonProps["bindings"];
  readonly unavailable: boolean;
}): UICommonProps["bindings"] {
  if (options.bindings !== undefined) return options.bindings;
  if (options.actionCommandId === undefined) return undefined;
  return actionBindings(
    options.actionCommandId,
    options.actionLabel,
    options.unavailable,
    ["Enter", " "],
    options.actionId,
  );
}

function badgeClassNameFor(
  tone: NonNullable<BadgeProps["tone"]>,
  style: UICommonProps["style"] | undefined,
  noColor: boolean,
): string | undefined {
  return noColor ? badgeNoColorClassName(style) : badgeClassName(tone, style);
}

function badgeTone(
  sourceTone: BadgeProps["tone"],
  status: BadgeStatus | undefined,
  variant: BadgeVariant | undefined,
): NonNullable<BadgeProps["tone"]> {
  if (sourceTone !== undefined) return sourceTone;
  const candidate = status ?? (isBadgeStatus(variant) ? variant : undefined);
  return candidate === "info" ? "accent" : (candidate ?? "default");
}

function isBadgeStatus(value: BadgeVariant | undefined): value is BadgeStatus {
  return (
    value === "default" ||
    value === "accent" ||
    value === "info" ||
    value === "success" ||
    value === "warning" ||
    value === "danger"
  );
}

function badgeMarker(tone: NonNullable<BadgeProps["tone"]>): string {
  switch (tone) {
    case "accent":
      return "[i]";
    case "success":
      return "[+]";
    case "warning":
      return "[!]";
    case "danger":
      return "[x]";
    case "default":
      return "[ ]";
  }
}

function badgeCount(value: number | bigint, requestedMaximum: number): string {
  const maximum = boundedBadgeMaximum(requestedMaximum);
  if (typeof value === "bigint") {
    if (value <= 0n) return "0";
    return value > BigInt(maximum) ? `${String(maximum)}+` : String(value);
  }
  if (!Number.isSafeInteger(value) || value <= 0) return "0";
  return value > maximum ? `${String(maximum)}+` : String(value);
}

function boundedBadgeMaximum(value: number): number {
  return Number.isSafeInteger(value)
    ? Math.max(1, Math.min(MAX_BADGE_COUNT, value))
    : DEFAULT_BADGE_MAX_COUNT;
}

function badgeRemoveButton(options: {
  readonly actionId?: UIKey;
  readonly bindings: UICommonProps["bindings"];
  readonly commandId: string;
  readonly disabled: boolean;
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly partStyle: BadgePartStyles["remove"];
}): UIElement {
  const bindings =
    options.bindings ??
    actionBindings(
      options.commandId,
      options.label,
      options.disabled,
      ["Enter", " ", "Escape"],
      options.actionId,
    );
  return Button({
    ...(options.id === undefined ? {} : { id: options.id }),
    className: options.partStyle?.className,
    label: options.label,
    commandId: options.commandId,
    disabled: options.disabled,
    bindings,
    style: mergeInteraction(
      mergeLayout(options.partStyle?.style, {
        direction: "row",
        width: cells(3),
        height: cells(1),
        padding: 0,
        overflow: "clip",
      }),
      { disabled: options.disabled, focusable: !options.disabled },
    ),
    children: Text({ text: "[x]" }),
  });
}

function badgeClassName(
  tone: NonNullable<BadgeProps["tone"]>,
  style: UICommonProps["style"] | undefined,
): string | undefined {
  if (style?.recipe !== undefined) return undefined;
  switch (tone) {
    case "accent":
      return "row p-0 bg-raised focus:inverse hover:inverse disabled:dim disabled:fg-muted";
    case "success":
      return "row p-0 bg-raised focus:inverse hover:inverse disabled:dim disabled:fg-muted";
    case "warning":
      return "row p-0 bg-raised focus:inverse hover:inverse disabled:dim disabled:fg-muted";
    case "danger":
      return "row p-0 bg-raised focus:inverse hover:inverse disabled:dim disabled:fg-muted";
    case "default":
      return "row p-0 bg-raised focus:inverse hover:inverse disabled:dim disabled:fg-muted";
  }
}

function badgeNoColorClassName(style: UICommonProps["style"] | undefined): string | undefined {
  return style?.recipe === undefined
    ? "row p-0 bold focus:inverse hover:inverse disabled:dim"
    : undefined;
}
