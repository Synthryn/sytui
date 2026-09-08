import type { CommandLegendRoute } from "@sytui/core";
import { boundedGraphemePrefix } from "@sytui/controllers";
import { View as NativeView, type UICommonProps, type UIElement } from "@sytui/jsx";

import {
  createKeymapKeyHints,
  formatKeyHint as formatCanonicalKeyHint,
  type KeymapKeyHint,
  type KeymapProtocol,
} from "./keymap.ts";
import { applyPartStyle, cleanProps } from "./component-utils.ts";
import { mergeInteraction, mergeLayout, mergeUIStyle, withRole } from "./component-helpers.ts";
import { Text } from "./controls.ts";
import type { CatalogueComponent, UIPartStyles } from "./component-types.ts";
import { mergeUIClassName } from "./theme.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";

export const DEFAULT_KEY_HINT_COLUMNS = 80;
export const MAX_KEY_HINT_COLUMNS = 32_768;
export const MAX_KEY_HINT_ROUTES = 8;
export const MAX_KEY_HINT_TEXT_LENGTH = 4_096;

/** Platform vocabulary used only to choose human-readable modifier labels. */
export type KeyHintPlatform = "generic" | "linux" | "mac" | "macos" | "windows";

/** A normalized route from the command registry; key grammar stays in core. */
export type KeyHintRoute = Pick<CommandLegendRoute, "display" | "sequence" | "multiStroke">;

/** Named styling hooks for the passive key hint and its generated pieces. */
export type KeyHintPartStyles = UIPartStyles<"root" | "key" | "separator" | "unavailable">;

export interface KeyHintProps extends UICommonProps {
  /** One canonical route. Use `routes` for alternatives. */
  readonly route?: KeyHintRoute;
  /** Alternative canonical routes for the same command. */
  readonly routes?: readonly KeyHintRoute[];
  /** Reusable output from {@link createKeymapKeyHints}. */
  readonly hints?: readonly KeymapKeyHint[];
  readonly commandId?: string;
  readonly label?: string;
  readonly description?: string;
  readonly protocol?: KeymapProtocol;
  readonly platform?: KeyHintPlatform;
  /** Explicitly mark an otherwise valid route unavailable in this context. */
  readonly available?: boolean;
  readonly disabled?: boolean;
  readonly separator?: string;
  readonly unavailableLabel?: string;
  readonly maxRoutes?: number;
  /** Keep alternatives on one line when false; native text remains the layout boundary. */
  readonly wrap?: boolean;
  readonly noColor?: boolean;
  readonly columns?: number;
  readonly partStyles?: KeyHintPartStyles;
}

/** Format a canonical route using platform-friendly modifier names. */
export function formatKeyHintForPlatform(
  route: KeyHintRoute,
  protocol: KeymapProtocol = "enhanced",
  platform: KeyHintPlatform = "generic",
): string {
  const display = formatCanonicalKeyHint(route, protocol);
  if (protocol === "classic") return display;
  const modifiers = platformModifiers(platform);
  return display
    .replaceAll("Ctrl+", `${modifiers.control}+`)
    .replaceAll("Alt+", `${modifiers.alt}+`)
    .replaceAll("Shift+", `${modifiers.shift}+`)
    .replaceAll("Meta+", `${modifiers.meta}+`);
}

/** Alias with the option ordering used by callers that start from the route. */
export const formatPlatformKeyHint = formatKeyHintForPlatform;

/** A passive key hint. It never creates bindings or dispatches command IDs. */
export const KeyHint: CatalogueComponent<KeyHintProps> = (props: KeyHintProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => KeyHint(resolvedProps));
  }
  const {
    children,
    route,
    routes,
    hints,
    commandId: _commandId,
    label: sourceLabel = "keyboard shortcut",
    description: sourceDescription,
    protocol = "enhanced",
    platform = "generic",
    available: sourceAvailable,
    disabled = false,
    separator: sourceSeparator = " / ",
    unavailableLabel: sourceUnavailableLabel = "unavailable",
    maxRoutes,
    wrap = false,
    noColor = false,
    columns,
    partStyles,
    bindings: _bindings,
    ...rest
  } = props;
  void _bindings;
  void _commandId;

  const label = boundedText(sourceLabel, MAX_KEY_HINT_TEXT_LENGTH, "keyboard shortcut");
  const separator = boundedSeparator(sourceSeparator);
  const unavailableLabel = boundedText(
    sourceUnavailableLabel,
    MAX_KEY_HINT_TEXT_LENGTH,
    "unavailable",
  );
  const routeLimit = boundedRouteLimit(maxRoutes);
  const sourceRoutes = routes === undefined ? (route === undefined ? [] : [route]) : routes;
  const routeSource = sourceRoutes.slice(0, routeLimit);
  const rendered = hintPresentation({
    hints,
    platform,
    protocol,
    routeSource,
    routeTruncated: sourceRoutes.length > routeSource.length,
    routeLimit,
  });
  const available = hintAvailability({
    disabled,
    hints: rendered.hints,
    sourceAvailable,
  });
  const safeDescription = boundedOptional(sourceDescription);
  const safeColumns = boundedKeyHintColumns(columns);
  const values = displayValues(available, rendered.hints, unavailableLabel);
  const display = hintDisplay(values, separator, rendered.truncated, unavailableLabel);
  const keyChildren = hintChildren({
    available,
    hints: values,
    noColor,
    partStyles,
    separator,
    truncated: available && rendered.truncated,
    unavailableLabel,
  });
  const style = keyHintStyle(rest.style, partStyles, wrap, safeColumns, available);
  return NativeView(
    cleanProps({
      ...rest,
      children: [...keyChildren, ...(children === undefined ? [] : [children])],
      className: mergeUIClassName(rest.className, partStyles?.root?.className),
      label,
      style,
      semantics: keyHintSemantics(rest.semantics, label, display, safeDescription, available),
    }),
  );
};

function displayValues(
  available: boolean,
  hints: readonly PresentedHint[],
  unavailableLabel: string,
): readonly string[] {
  return available
    ? hints.filter((hint) => hint.available).map((hint) => hint.display)
    : [unavailableLabel];
}

function hintDisplay(
  values: readonly string[],
  separator: string,
  truncated: boolean,
  unavailableLabel: string,
): string {
  return boundedText(
    values.join(separator) + (truncated ? " …" : ""),
    MAX_KEY_HINT_TEXT_LENGTH,
    unavailableLabel,
  );
}

function keyHintStyle(
  source: UICommonProps["style"],
  partStyles: KeyHintPartStyles | undefined,
  wrap: boolean,
  columns: number,
  available: boolean,
): UICommonProps["style"] {
  const rootStyle = mergeUIStyle(source, partStyles?.root?.style);
  return mergeInteraction(
    mergeLayout(rootStyle, {
      direction: wrap ? "column" : "row",
      width: rootStyle?.layout?.width ?? { kind: "cells", value: columns },
      ...(wrap ? {} : { height: rootStyle?.layout?.height ?? { kind: "cells", value: 1 } }),
      overflow: rootStyle?.layout?.overflow ?? "clip",
    }),
    { disabled: !available, focusable: false },
  );
}

function keyHintSemantics(
  source: UICommonProps["semantics"],
  label: string,
  display: string,
  description: string | undefined,
  available: boolean,
): UICommonProps["semantics"] {
  return withRole(
    {
      ...source,
      value: display,
      ...(description === undefined
        ? available
          ? {}
          : { description: "shortcut unavailable" }
        : { description }),
      state: { ...source?.state, disabled: !available },
    },
    "status",
    label,
  );
}

interface HintPresentationOptions {
  readonly hints: readonly KeymapKeyHint[] | undefined;
  readonly platform: KeyHintPlatform;
  readonly protocol: KeymapProtocol;
  readonly routeSource: readonly KeyHintRoute[];
  readonly routeTruncated: boolean;
  readonly routeLimit: number;
}

interface HintPresentation {
  readonly hints: readonly PresentedHint[];
  readonly truncated: boolean;
}

interface PresentedHint {
  readonly display: string;
  readonly available: boolean;
}

function hintPresentation(options: HintPresentationOptions): HintPresentation {
  if (options.hints !== undefined) {
    return {
      hints: options.hints.slice(0, options.routeLimit).map((hint) => ({
        display: boundedText(hint.display, MAX_KEY_HINT_TEXT_LENGTH, "unbound"),
        available: hint.available && usableHintText(hint.display),
      })),
      truncated: options.hints.length > options.routeLimit,
    };
  }
  const validRoutes = options.routeSource.filter(isKeyHintRoute);
  const canonicalHints = createKeymapKeyHints(validRoutes, options.protocol);
  const hints = options.routeSource.map((candidate): PresentedHint => {
    if (!isKeyHintRoute(candidate)) return { display: "unbound", available: false };
    if (options.platform === "generic") {
      return {
        display: canonicalHints[validRoutes.indexOf(candidate)]?.display ?? "unbound",
        available: true,
      };
    }
    return {
      display: formatRoute(candidate, options.protocol, options.platform, MAX_KEY_HINT_TEXT_LENGTH),
      available: true,
    };
  });
  return { hints, truncated: options.routeTruncated };
}

function hintAvailability(options: {
  readonly disabled: boolean;
  readonly hints: readonly PresentedHint[];
  readonly sourceAvailable: boolean | undefined;
}): boolean {
  if (options.disabled || options.sourceAvailable === false) return false;
  return options.hints.some((hint) => hint.available);
}

function hintChildren(options: {
  readonly available: boolean;
  readonly hints: readonly string[];
  readonly noColor: boolean;
  readonly partStyles: KeyHintPartStyles | undefined;
  readonly separator: string;
  readonly truncated: boolean;
  readonly unavailableLabel: string;
}): UIElement[] {
  if (!options.available) {
    return [
      applyPartStyle(
        Text({ text: options.unavailableLabel, tone: options.noColor ? "default" : "muted" }),
        options.partStyles?.unavailable,
      ),
    ];
  }
  const children = options.hints.flatMap((hint, index) => [
    ...(index === 0
      ? []
      : [applyPartStyle(Text({ text: options.separator }), options.partStyles?.separator)]),
    applyPartStyle(
      Text({ text: hint, tone: options.noColor ? "default" : "accent" }),
      options.partStyles?.key,
    ),
  ]);
  if (options.truncated) {
    children.push(
      applyPartStyle(
        Text({ text: " …", tone: options.noColor ? "default" : "muted" }),
        options.partStyles?.separator,
      ),
    );
  }
  return children;
}

function formatRoute(
  route: KeyHintRoute,
  protocol: KeymapProtocol,
  platform: KeyHintPlatform,
  maximum: number,
): string {
  if (!isKeyHintRoute(route)) return "unbound";
  return boundedText(formatKeyHintForPlatform(route, protocol, platform), maximum, "unbound");
}

function isKeyHintRoute(value: KeyHintRoute): value is KeyHintRoute {
  const sequence: unknown = value?.sequence;
  return (
    value !== null &&
    typeof value === "object" &&
    typeof value.display === "string" &&
    Array.isArray(sequence) &&
    sequence.length > 0 &&
    sequence.every(isUsableKeyStroke) &&
    typeof value.multiStroke === "boolean"
  );
}

function isUsableKeyStroke(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  if (!("key" in value)) return false;
  const key = value.key;
  return typeof key === "string" && key.length > 0;
}

function usableHintText(value: string): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function platformModifiers(platform: KeyHintPlatform): Readonly<{
  readonly control: string;
  readonly alt: string;
  readonly shift: string;
  readonly meta: string;
}> {
  switch (platform) {
    case "mac":
    case "macos":
      return { control: "Ctrl", alt: "Option", shift: "Shift", meta: "Cmd" };
    case "windows":
      return { control: "Ctrl", alt: "Alt", shift: "Shift", meta: "Win" };
    case "linux":
      return { control: "Ctrl", alt: "Alt", shift: "Shift", meta: "Super" };
    case "generic":
      return { control: "Ctrl", alt: "Alt", shift: "Shift", meta: "Meta" };
  }
}

function boundedRouteLimit(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return MAX_KEY_HINT_ROUTES;
  return Math.max(1, Math.min(MAX_KEY_HINT_ROUTES, value));
}

function boundedKeyHintColumns(value: number): number {
  if (!Number.isSafeInteger(value)) return 1;
  return Math.max(1, Math.min(MAX_KEY_HINT_COLUMNS, boundedColumns(value)));
}

function boundedOptional(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = boundedText(value, MAX_KEY_HINT_TEXT_LENGTH, "");
  return normalized.length === 0 ? undefined : normalized;
}

function boundedSeparator(value: string): string {
  if (typeof value !== "string") return " / ";
  const normalized = value.replace(/[\r\n]+/gu, " ");
  return normalized.length === 0
    ? " / "
    : normalized.length <= MAX_KEY_HINT_TEXT_LENGTH
      ? normalized
      : boundedGraphemePrefix(normalized, MAX_KEY_HINT_TEXT_LENGTH);
}

function boundedText(value: string, maximum: number, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  return normalized.length <= maximum ? normalized : boundedGraphemePrefix(normalized, maximum);
}
