import { retainDefaultTextSelection } from "@sytui/jsx/_internal/semantic-projection";
import {
  Input as NativeInput,
  Text as NativeText,
  View as NativeView,
  retainInputController,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIStyle,
} from "@sytui/jsx";
import type { UnicodeProfileId } from "@sytui/core";
import { boundedGraphemePrefix } from "@sytui/controllers";
import {
  appendEmphasis,
  cells,
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergePaint,
  mergeUIStyle,
  withDisabled,
  withRole,
  withValue,
} from "./component-helpers.ts";
import {
  actionBindings,
  appendPointerRoutes,
  applyPartStyle,
  applyPartStyleToChild,
  boundedComponentId,
  cleanProps,
} from "./component-utils.ts";
import type {
  CatalogueComponent,
  ButtonProps,
  InputProps,
  TextProps,
  UIPartStyles,
} from "./component-types.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { withResponsiveColumns } from "./responsive.ts";

const DEFAULT_CONTROL_COLUMNS = 80;
const MAX_CONTROL_COLUMNS = 32_768;
const MAX_CONTROL_LABEL_LENGTH = 4_096;
const MAX_CONTROL_ERROR_LENGTH = 4_096;

/** Unavailable-state paint of the first-party recipes; a replacement recipe paints its own. */
const UNAVAILABLE_CLASS_NAME = "dim fg-muted";

/** A button's text label is not a target of its own: a click on it resolves to the button. Shortcut: only direct Text children, not text nested in a wrapper. */
const LABEL_HIT_THROUGH: UIStyle = { interaction: { pointerEvents: "none" } };

function labelsHitThrough(child: UIChild | undefined): UIChild | undefined {
  if (Array.isArray(child)) return Object.freeze(child.map((item) => labelsHitThrough(item) ?? item));
  if (typeof child !== "object" || child === null || !("kind" in child) || child.kind !== "text") {
    return child;
  }
  return applyPartStyle(child, { style: LABEL_HIT_THROUGH });
}

export const Button: CatalogueComponent<ButtonProps> = (props: ButtonProps): UIElement => {
  const {
    children,
    className: sourceClassName,
    label = "button",
    role = "button",
    disabled = false,
    commandId = "button.activate",
    variant = "secondary",
    bindings,
    partStyles,
    ...rest
  } = props;
  const safeLabel = boundedText(label, MAX_CONTROL_LABEL_LENGTH, "button");
  const rootStyle = buttonRootStyle(
    mergeUIStyle(rest.style, partStyles?.root?.style),
    partStyles?.root?.className,
  );
  const unavailable = disabledByAuthoring(disabled, rootStyle, rest.semantics);
  // A disabled filled variant drops its fill: muted text on an accent or danger
  // background is unreadable, so it falls back to the quiet surface.
  const variantClassName = unavailable
    ? BUTTON_DISABLED_VARIANT_CLASS_NAMES[variant]
    : BUTTON_VARIANT_CLASS_NAMES[variant];
  // shadcn buttons pad the label horizontally; a caller's own padding utility replaces the default.
  const callerClassName = mergeUIClassName(sourceClassName, partStyles?.root?.className);
  const defaultPadding =
    callerClassName !== undefined && /(?:^|\s)(?:[\w-]+:)*-?p[xylrse]?-/u.test(callerClassName)
      ? undefined
      : "px-2";
  const visualClassName = mergeUIClassName(
    rootStyle?.recipe === undefined
      ? mergeUIClassName(
          mergeUIClassName(buttonBaseClassName(variant, unavailable), defaultPadding),
          variantClassName,
        )
      : undefined,
    unavailable && rootStyle?.recipe === undefined ? UNAVAILABLE_CLASS_NAME : undefined,
  );
  return NativeView(
    cleanProps({
      ...rest,
      children: labelsHitThrough(applyPartStyleToChild(children, partStyles?.content)),
      className: mergeUIClassName(
        mergeUIClassName(visualClassName, sourceClassName),
        partStyles?.root?.className,
      ),
      label: safeLabel,
      style: mergeInteraction(buttonLayoutStyle(rootStyle), {
        disabled: unavailable,
        focusable: rootStyle?.interaction?.focusable ?? true,
      }),
      semantics: withRole(withDisabled(rest.semantics, unavailable), role, safeLabel),
      bindings:
        bindings === undefined
          ? actionBindings(commandId, safeLabel, unavailable, ["Enter", " "])
          : unavailable
            ? disableBindings(bindings)
            : bindings,
    }),
  );
};

/**
 * `inverse` swaps a label's colours, so on a filled variant it would punch the
 * surface colour through the fill under the label (and, on a one-row button
 * with no visible border, leave no fill at all). Filled buttons keep their
 * fill and mark focus and hover with an underline plus the focus border.
 */
const FILLED_BUTTON_BASE_CLASS_NAME = [
  ...UI_THEME_CLASS_NAMES["ui-button"]
    .split(" ")
    .filter((token) => token !== "focus:inverse" && token !== "hover:inverse"),
  "focus:underline",
  "hover:underline",
].join(" ");

function buttonBaseClassName(
  variant: NonNullable<ButtonProps["variant"]>,
  unavailable: boolean,
): string {
  return !unavailable && (variant === "primary" || variant === "danger")
    ? FILLED_BUTTON_BASE_CLASS_NAME
    : UI_THEME_CLASS_NAMES["ui-button"];
}

/**
 * Utilities each variant adds over the button recipe; secondary is the recipe itself.
 * Filled variants take the surface colour as their label colour: it is the token a
 * theme already keeps legible against its accent and danger fills.
 */
const BUTTON_VARIANT_CLASS_NAMES: Readonly<Record<NonNullable<ButtonProps["variant"]>, string>> =
  Object.freeze({
    primary: "bg-accent border-accent fg-surface bold",
    secondary: "",
    ghost: "bg-transparent",
    danger: "bg-danger border-danger fg-surface bold",
  });

const BUTTON_DISABLED_VARIANT_CLASS_NAMES: Readonly<
  Record<NonNullable<ButtonProps["variant"]>, string>
> = Object.freeze({
  primary: "bg-surface border-border",
  secondary: "",
  ghost: "bg-transparent",
  danger: "bg-surface border-border",
});

export const Text: CatalogueComponent<TextProps> = (props: TextProps): UIElement => {
  // Retain the content default separately from an explicit selection choice.
  const {
    tone = "default",
    selectable = true,
    weight,
    family,
    size,
    italic = false,
    ...rest
  } = props;
  const toned =
    tone === "muted"
      ? mergePaint(rest.style, {
          foreground: "muted",
          emphasis: appendEmphasis(rest.style?.paint?.emphasis, "dim"),
        })
      : (() => {
          const foreground =
            tone === "accent"
              ? "accent"
              : tone === "danger"
                ? "danger"
                : tone === "success"
                  ? "success"
                  : undefined;
          return foreground === undefined ? rest.style : mergePaint(rest.style, { foreground });
        })();
  let emphasis = toned?.paint?.emphasis;
  // Typed emphasis wins over utility emphasis, so cells get bold from here too.
  if (textWeightValue(weight) >= CELL_BOLD_WEIGHT) emphasis = appendEmphasis(emphasis, "bold");
  if (italic) emphasis = appendEmphasis(emphasis, "italic");
  const emphasized = emphasis === toned?.paint?.emphasis ? toned : mergePaint(toned, { emphasis });
  const style = appendPartUtilities(emphasized, textTypographyClassName(weight, family, size));
  const element = NativeText(cleanProps({ ...rest, selectable, style }));
  return props.selectable === undefined ? retainDefaultTextSelection(element) : element;
};

/** Cells have no weights between normal and bold: semibold and heavier render bold. */
const CELL_BOLD_WEIGHT = 600;

function textWeightValue(weight: TextProps["weight"]): number {
  if (weight === undefined) return 0;
  if (typeof weight === "number") return weight;
  return TEXT_WEIGHT_VALUES[weight] ?? 0;
}

/** Typography utilities for the Text props; an unset prop contributes nothing. */
function textTypographyClassName(
  weight: TextProps["weight"],
  family: TextProps["family"],
  size: TextProps["size"],
): string | undefined {
  const utilities: string[] = [];
  if (weight !== undefined) {
    const name = typeof weight === "number" ? TEXT_WEIGHT_NAMES[weight] : weight;
    if (name === undefined) {
      throw new RangeError(`Text weight must be 100-900 in steps of 100 or a weight name`);
    }
    utilities.push(`font-${name}`);
  }
  if (family !== undefined) utilities.push(`font-${family}`);
  if (size !== undefined) utilities.push(`text-${size}`);
  return utilities.length === 0 ? undefined : utilities.join(" ");
}

const TEXT_WEIGHT_VALUES: Readonly<Record<string, number>> = Object.freeze({
  thin: 100,
  extralight: 200,
  light: 300,
  normal: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
  extrabold: 800,
  black: 900,
});

const TEXT_WEIGHT_NAMES: Readonly<Record<number, string>> = Object.freeze({
  100: "thin",
  200: "extralight",
  300: "light",
  400: "normal",
  500: "medium",
  600: "semibold",
  700: "bold",
  800: "extrabold",
  900: "black",
});

function appendPartUtilities(
  style: UICommonProps["style"] | undefined,
  className: UICommonProps["className"] | undefined,
): UICommonProps["style"] | undefined {
  if (typeof className !== "string" || className.trim().length === 0) return style;
  const utilities = style?.utilities;
  return {
    ...style,
    utilities: [
      ...(utilities === undefined ? [] : typeof utilities === "string" ? [utilities] : utilities),
      className,
    ],
  };
}

function buttonRootStyle(
  style: UICommonProps["style"] | undefined,
  rootClassName: UICommonProps["className"] | undefined,
): UICommonProps["style"] | undefined {
  return appendPartUtilities(style, rootClassName);
}

function buttonLayoutStyle(style: UICommonProps["style"] | undefined): UICommonProps["style"] {
  const direction = style?.layout?.direction ?? "row";
  const withDefaultWidth =
    style?.layout?.width === undefined && style?.variant?.layout?.width === undefined
      ? {
          ...style,
          variant: {
            ...style?.variant,
            layout: { ...style?.variant?.layout, width: fraction(1) },
          },
        }
      : style;
  return mergeLayout(withDefaultWidth, {
    direction,
    overflow: style?.layout?.overflow ?? "clip",
  });
}

export const Input: CatalogueComponent<InputProps> = (props: InputProps): UIElement => {
  const {
    className: sourceClassName,
    label = "input",
    disabled = false,
    readOnly = false,
    error: sourceError,
    invalid = false,
    controller,
    partStyles,
    ...rest
  } = props;
  const multiline = rest.multiline === true;
  const value = controller?.snapshot.value ?? rest.value;
  const cursor = controller?.snapshot.cursor ?? rest.cursor;
  const selectionStart = controller?.snapshot.selectionStart ?? rest.selectionStart;
  const selectionEnd = controller?.snapshot.selectionEnd ?? rest.selectionEnd;
  const controllerDisabled = controllerFlag(controller?.snapshot, "disabled");
  const controllerReadOnly = controllerFlag(controller?.snapshot, "readOnly");
  const effectiveReadOnly = readOnly || controllerReadOnly;
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const inputStyle = mergeUIStyle(rootStyle, partStyles?.input?.style);
  const unavailable = disabledByAuthoring(
    disabled || controllerDisabled,
    inputStyle,
    rest.semantics,
  );
  const error = normalizeMessage(sourceError, MAX_CONTROL_ERROR_LENGTH);
  const isInvalid = invalid || error !== undefined;
  const description = inputDescription(
    rest.semantics?.description,
    error,
    effectiveReadOnly,
    isInvalid,
  );
  const visualClassName = inputVisualClassName(
    inputStyle,
    unavailable,
    effectiveReadOnly,
    isInvalid,
  );
  const element = NativeInput(
    cleanProps({
      ...rest,
      className: mergeUIClassName(
        mergeUIClassName(
          mergeUIClassName(visualClassName, sourceClassName),
          partStyles?.root?.className,
        ),
        partStyles?.input?.className,
      ),
      cursor,
      selectionStart,
      selectionEnd,
      viewport: controller?.snapshot.viewport,
      value,
      multiline,
      ...(effectiveReadOnly ? { readOnly: true } : {}),
      style: mergeInteraction(inputLayout(inputStyle), { disabled: unavailable, focusable: true }),
      semantics: inputSemantics(rest.semantics, value, label, unavailable, description),
      bindings: inputBindings(rest.bindings, multiline, unavailable),
    }),
  );
  return controller === undefined ? element : retainInputController(element, controller, multiline);
};

function inputLayout(style: UICommonProps["style"]): UICommonProps["style"] {
  return mergeLayout(style, {
    width: style?.layout?.width ?? fraction(1),
    overflow: style?.layout?.overflow ?? "clip",
  });
}

export interface RadioProps extends UICommonProps {
  readonly label?: string;
  /** Controlled selection state. `selected` is an ergonomic alias for `checked`. */
  readonly checked?: boolean;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  /** Loading radios retain their state but cannot be activated. */
  readonly loading?: boolean;
  /** Bounded validation text included in the control's accessible description. */
  readonly error?: string;
  /** Terminal columns supplied to the native text layout boundary. */
  readonly columns?: number;
  /** Unicode width profile supplied to the native text layout boundary. */
  readonly unicodeProfile?: UnicodeProfileId;
  readonly commandId?: string;
  readonly value?: string;
}

/** A controlled single-choice control with paired keyboard and pointer routes. */
export const Radio: CatalogueComponent<RadioProps> = (props: RadioProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Radio(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    label = "radio",
    checked,
    selected,
    disabled = false,
    loading = false,
    error: sourceError,
    columns,
    unicodeProfile,
    commandId = "radio.select",
    value,
    ...rest
  } = props;
  const safeLabel = boundedText(label, MAX_CONTROL_LABEL_LENGTH, "radio");
  const error = normalizeMessage(sourceError, MAX_CONTROL_ERROR_LENGTH);
  const isSelected = selected ?? checked ?? false;
  const unavailable = loading || disabledByAuthoring(disabled, rest.style, rest.semantics);
  const visualClassName = mergeUIClassName(
    rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-radio"] : undefined,
    unavailable && rest.style?.recipe === undefined ? UNAVAILABLE_CLASS_NAME : undefined,
  );
  const marker = loading ? "(~)" : isSelected ? "(*)" : "( )";
  const suffix = loading ? " loading" : error === undefined ? "" : ` error: ${error}`;
  const text = fitColumns(
    `${marker} ${safeLabel}${suffix}`,
    boundedColumns(columns),
    unicodeProfile,
  );
  const description = descriptionFor(rest.semantics?.description, loading, error);
  return NativeView(
    cleanProps({
      ...rest,
      className: mergeUIClassName(visualClassName, sourceClassName),
      label: safeLabel,
      children: [Text({ text }), ...(children === undefined ? [] : [children])],
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "row",
          width: { kind: "fraction", weight: 1 },
          overflow: rest.style?.layout?.overflow ?? "clip",
        }),
        { disabled: unavailable, focusable: true },
      ),
      semantics: withRole(
        {
          ...rest.semantics,
          ...(value === undefined
            ? {}
            : { value: boundedText(value, MAX_CONTROL_LABEL_LENGTH, "") }),
          ...(description === undefined ? {} : { description }),
          state: {
            ...rest.semantics?.state,
            checked: isSelected,
            selected: isSelected,
            disabled: unavailable,
          },
        },
        "radio",
        safeLabel,
      ),
      bindings:
        rest.bindings === undefined
          ? actionBindings(commandId, `select ${safeLabel}`, unavailable, ["Enter", " "])
          : unavailable
            ? disableBindings(rest.bindings)
            : rest.bindings,
    }),
  );
};

export type SwitchPartStyles = UIPartStyles<"root" | "track" | "thumb" | "label">;

export interface SwitchProps extends UICommonProps {
  readonly label?: string;
  /** Controlled state. `defaultChecked` supplies the initial projection. */
  readonly checked?: boolean;
  readonly defaultChecked?: boolean;
  readonly disabled?: boolean;
  /** Loading switches retain their state but cannot be activated. */
  readonly loading?: boolean;
  /** Bounded validation text included in the control's accessible description. */
  readonly error?: string;
  /** Keep the state marker readable when colour is unavailable. */
  readonly noColor?: boolean;
  /** Render only the deterministic text/cell fallback. */
  readonly forceCell?: boolean;
  /** Keep the track and thumb static for reduced-motion users. */
  readonly reducedMotion?: boolean;
  /** Terminal columns supplied to the native text layout boundary. */
  readonly columns?: number;
  /** Unicode width profile supplied to the native text layout boundary. */
  readonly unicodeProfile?: UnicodeProfileId;
  readonly commandId?: string;
  readonly partStyles?: SwitchPartStyles;
}

/** A controlled on/off switch with a deterministic track, thumb, and cell fallback. */
export const Switch: CatalogueComponent<SwitchProps> = (props: SwitchProps): UIElement => {
  const columns = props.columns;
  if (columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Switch(resolvedProps));
  }
  return renderSwitch({ ...props, columns });
};

function renderSwitch(props: SwitchProps & { readonly columns: number }): UIElement {
  const {
    children,
    className: sourceClassName,
    label: sourceLabel = "switch",
    checked,
    defaultChecked = false,
    disabled = false,
    loading = false,
    error: sourceError,
    noColor = false,
    forceCell = false,
    reducedMotion = false,
    columns,
    unicodeProfile,
    commandId = "switch.toggle",
    partStyles,
    ...rest
  } = props;
  const safeLabel = boundedText(sourceLabel, MAX_CONTROL_LABEL_LENGTH, "switch");
  const error = normalizeMessage(sourceError, MAX_CONTROL_ERROR_LENGTH);
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const checkedState = checked ?? defaultChecked;
  const unavailable = switchUnavailable(disabled, loading, rootStyle, rest.semantics);
  const visualClassName = switchVisualClassName(rootStyle, noColor, unavailable);
  const state = switchState(checkedState, loading);
  const description = descriptionFor(rest.semantics?.description, loading, error);
  // The pill carries the state; the `[on]` text form stays for forced cells and no-colour.
  const textForm = forceCell || noColor;
  const text = switchText(state, safeLabel, error, loading, columns, unicodeProfile, textForm);
  const fallback = applyPartStyle(Text({ text }), partStyles?.label);
  const track = textForm
    ? undefined
    : switchTrack({
        checked: checkedState,
        id: rest.id,
        label: safeLabel,
        loading,
        noColor,
        partStyles,
      });
  return NativeView(
    cleanProps({
      ...rest,
      className: mergeUIClassName(
        mergeUIClassName(visualClassName, sourceClassName),
        partStyles?.root?.className,
      ),
      label: safeLabel,
      children: switchChildren(fallback, track, children),
      style: mergeInteraction(
        mergeLayout(rootStyle, {
          direction: rootStyle?.layout?.direction ?? "row",
          width: rootStyle?.layout?.width ?? fraction(1),
          overflow: rootStyle?.layout?.overflow ?? "clip",
        }),
        { disabled: unavailable, focusable: true },
      ),
      semantics: switchSemantics({
        source: rest.semantics,
        description,
        reducedMotion,
        checked: checkedState,
        disabled: unavailable,
        label: safeLabel,
        value: state,
      }),
      bindings: switchBindings(rest.bindings, commandId, safeLabel, unavailable),
    }),
  );
}

function switchUnavailable(
  disabled: boolean,
  loading: boolean,
  style: UICommonProps["style"],
  semantics: UICommonProps["semantics"],
): boolean {
  return loading || disabledByAuthoring(disabled, style, semantics);
}

function switchVisualClassName(
  style: UICommonProps["style"],
  noColor: boolean,
  unavailable: boolean,
): string | undefined {
  return mergeUIClassName(
    noColor ? switchNoColorClassName(style) : switchThemeClassName(style),
    unavailable && style?.recipe === undefined ? UNAVAILABLE_CLASS_NAME : undefined,
  );
}

function switchState(checked: boolean, loading: boolean): "loading" | "on" | "off" {
  return loading ? "loading" : checked ? "on" : "off";
}

function switchText(
  state: "loading" | "on" | "off",
  label: string,
  error: string | undefined,
  loading: boolean,
  columns: number,
  unicodeProfile: UnicodeProfileId | undefined,
  textForm: boolean,
): string {
  const suffix = loading ? "" : error === undefined ? "" : ` error: ${error}`;
  const head = textForm ? `[${state}] ` : "";
  return fitColumns(`${head}${label}${suffix}`, boundedColumns(columns), unicodeProfile);
}

function switchSemantics(options: {
  readonly source: UICommonProps["semantics"];
  readonly description: string | undefined;
  readonly reducedMotion: boolean;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly label: string;
  readonly value: "loading" | "on" | "off";
}): UICommonProps["semantics"] {
  return withRole(
    {
      ...options.source,
      ...(options.description === undefined ? {} : { description: options.description }),
      ...(options.reducedMotion && options.source?.live === undefined
        ? { live: "off" as const }
        : {}),
      state: {
        ...options.source?.state,
        checked: options.checked,
        disabled: options.disabled,
      },
      value: options.source?.value ?? options.value,
    },
    "switch",
    options.label,
  );
}

function switchBindings(
  source: UICommonProps["bindings"],
  commandId: string,
  label: string,
  unavailable: boolean,
): UICommonProps["bindings"] {
  if (source === undefined)
    return actionBindings(commandId, `toggle ${label}`, unavailable, ["Enter", " "]);
  return unavailable ? disableBindings(source) : source;
}

function switchThemeClassName(style: UICommonProps["style"]): string | undefined {
  return style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-switch"] : undefined;
}

function switchNoColorClassName(style: UICommonProps["style"]): string | undefined {
  return style?.recipe === undefined
    ? "row p-0 bold focus:inverse hover:inverse disabled:dim"
    : undefined;
}

function switchChildren(
  fallback: UIElement,
  track: UIElement | undefined,
  children: UIChild | undefined,
): UIChild[] {
  const content: UIChild[] = track === undefined ? [fallback] : [track, fallback];
  if (children !== undefined) content.push(children);
  return content;
}

function switchTrack(options: {
  readonly checked: boolean;
  readonly id: UICommonProps["id"];
  readonly label: string;
  readonly loading: boolean;
  readonly noColor: boolean;
  readonly partStyles: SwitchPartStyles | undefined;
}): UIElement {
  const baseId = options.id === undefined ? undefined : boundedComponentId(String(options.id));
  const thumb = switchThumb({
    checked: options.checked,
    id: childId(baseId, "thumb"),
    loading: options.loading,
    noColor: options.noColor,
    partStyle: options.partStyles?.thumb,
  });
  const position = options.loading ? 1 : options.checked ? 3 : 0;
  const before = position > 0 ? switchSpacer(childId(baseId, "before"), position) : undefined;
  const after = position < 3 ? switchSpacer(childId(baseId, "after"), 3 - position) : undefined;
  const trackStyle =
    mergeUIStyle(
      {
        layout: { direction: "row", width: cells(5), height: cells(1), overflow: "clip" },
        interaction: { disabled: true, focusable: false, pointerEvents: "none" },
        ...(options.noColor || options.partStyles?.track?.style?.recipe !== undefined
          ? {}
          : { paint: { background: options.checked ? "accent" : "border" } }),
      },
      options.partStyles?.track?.style,
    ) ?? {};
  return NativeView(
    cleanProps({
      id: childId(baseId, "track"),
      label: `${options.label} track`,
      className: mergeUIClassName("rounded-full", options.partStyles?.track?.className),
      children: [before, thumb, after].filter((child): child is UIElement => child !== undefined),
      style: {
        ...trackStyle,
        interaction: {
          ...trackStyle.interaction,
          disabled: true,
          focusable: false,
          pointerEvents: "none",
        },
      },
    }),
  );
}

function switchThumb(options: {
  readonly checked: boolean;
  readonly id: string | undefined;
  readonly loading: boolean;
  readonly noColor: boolean;
  readonly partStyle: SwitchPartStyles["thumb"];
}): UIElement {
  const foreground = options.loading ? "warning" : options.checked ? "heading" : "muted";
  const style =
    mergeUIStyle(
      {
        layout: { width: cells(2), height: cells(1), overflow: "clip" },
        interaction: { disabled: true, focusable: false, pointerEvents: "none" },
        ...(options.noColor || options.partStyle?.style?.recipe !== undefined
          ? {}
          : { paint: { background: foreground, foreground } }),
      },
      options.partStyle?.style,
    ) ?? {};
  return NativeView(
    cleanProps({
      id: options.id,
      className: mergeUIClassName("rounded-full", options.partStyle?.className),
      style: {
        ...style,
        interaction: {
          ...style.interaction,
          disabled: true,
          focusable: false,
          pointerEvents: "none",
        },
      },
    }),
  );
}

function switchSpacer(id: string | undefined, length: number): UIElement {
  return NativeView(
    cleanProps({
      id,
      style: {
        layout: { width: cells(length), height: cells(1), overflow: "clip" },
        interaction: { disabled: true, focusable: false, pointerEvents: "none" },
      },
    }),
  );
}

function childId(owner: string | undefined, part: string): string | undefined {
  return owner === undefined ? undefined : boundedComponentId(`${owner}:${part}`);
}

function boundedColumns(value: number | undefined): number {
  if (value === undefined) return DEFAULT_CONTROL_COLUMNS;
  if (!Number.isSafeInteger(value)) return 1;
  return Math.max(1, Math.min(MAX_CONTROL_COLUMNS, value));
}

function boundedText(value: string, maximum: number, fallback: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  if (normalized.length <= maximum) return normalized;
  return boundedGraphemePrefix(normalized, maximum);
}

function normalizeMessage(value: string | undefined, maximum: number): string | undefined {
  if (value === undefined) return undefined;
  const normalized = boundedText(value, maximum, "");
  return normalized.length === 0 ? undefined : normalized;
}

function controllerFlag(snapshot: object | undefined, flag: "disabled" | "readOnly"): boolean {
  if (snapshot === undefined || !(flag in snapshot)) return false;
  return flag === "disabled"
    ? "disabled" in snapshot && snapshot.disabled === true
    : "readOnly" in snapshot && snapshot.readOnly === true;
}

function inputVisualClassName(
  style: UICommonProps["style"] | undefined,
  disabled: boolean,
  readOnly: boolean,
  invalid: boolean,
): string | undefined {
  const defaults = style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-input"] : undefined;
  // A replacement recipe owns the disabled cue through its `disabled` variant;
  // `invalid` has no style predicate, so its paint stays with the component.
  const state =
    style?.recipe !== undefined
      ? undefined
      : disabled
        ? UNAVAILABLE_CLASS_NAME
        : readOnly
          ? "dim"
          : undefined;
  return mergeUIClassName(
    defaults,
    mergeUIClassName(state, invalid ? "fg-danger border-danger" : undefined),
  );
}

function inputSemantics(
  source: UICommonProps["semantics"] | undefined,
  value: string | undefined,
  label: string,
  disabled: boolean,
  description: string | undefined,
): UICommonProps["semantics"] {
  return withRole(
    withValue(
      {
        ...withDisabled(source, disabled),
        ...(description === undefined ? {} : { description }),
      },
      value,
    ),
    "textbox",
    label,
  );
}

function inputBindings(
  source: UICommonProps["bindings"] | undefined,
  multiline: boolean,
  disabled: boolean,
): UICommonProps["bindings"] {
  if (source !== undefined) return disabled ? disableBindings(source) : source;
  return appendPointerRoutes(
    actionBindings("input.focus", "focus input", disabled, [multiline ? "Control+Enter" : "Enter"]),
    [{ gesture: "drag", button: "primary" }],
  );
}

function inputDescription(
  source: string | undefined,
  error: string | undefined,
  readOnly: boolean,
  invalid: boolean,
): string | undefined {
  const parts = [
    source === undefined ? undefined : boundedText(source, MAX_CONTROL_ERROR_LENGTH, ""),
    readOnly ? "read-only" : undefined,
    invalid && error === undefined ? "invalid" : undefined,
    error === undefined ? undefined : `error: ${error}`,
  ].filter((part): part is string => part !== undefined && part.length > 0);
  return parts.length === 0 ? undefined : parts.join("; ");
}

function fitColumns(value: string, columns: number, profile: UnicodeProfileId | undefined): string {
  void columns;
  void profile;
  return value;
}

function descriptionFor(
  source: string | undefined,
  loading: boolean,
  error: string | undefined,
): string | undefined {
  const parts = [
    source === undefined ? undefined : boundedText(source, MAX_CONTROL_ERROR_LENGTH, ""),
    loading ? "loading" : undefined,
    error === undefined ? undefined : `error: ${error}`,
  ].filter((part): part is string => part !== undefined && part.length > 0);
  return parts.length === 0 ? undefined : parts.join("; ");
}

function disabledByAuthoring(
  disabled: boolean,
  style: UICommonProps["style"],
  semantics: UICommonProps["semantics"],
): boolean {
  return disabled || style?.interaction?.disabled === true || semantics?.state?.disabled === true;
}

export type { ButtonProps, InputProps, TextProps };
