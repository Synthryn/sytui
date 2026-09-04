import {
  Input as NativeInput,
  Text as NativeText,
  View as NativeView,
  retainInputController,
  type UICommonProps,
  type UIElement,
} from "@sytui/jsx";
import type { UnicodeProfileId } from "@sytui/core";
import { boundedGraphemePrefix } from "@sytui/controllers";
import {
  appendEmphasis,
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
  applyPartStyleToChild,
  cleanProps,
} from "./component-utils.ts";
import type { CatalogueComponent, ButtonProps, InputProps, TextProps } from "./component-types.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { withResponsiveColumns } from "./responsive.ts";

const DEFAULT_CONTROL_COLUMNS = 80;
const MAX_CONTROL_COLUMNS = 32_768;
const MAX_CONTROL_LABEL_LENGTH = 4_096;
const MAX_CONTROL_ERROR_LENGTH = 4_096;

export const Button: CatalogueComponent<ButtonProps> = (props: ButtonProps): UIElement => {
  const {
    children,
    className: sourceClassName,
    label = "button",
    role = "button",
    disabled = false,
    commandId = "button.activate",
    bindings,
    partStyles,
    ...rest
  } = props;
  const safeLabel = boundedText(label, MAX_CONTROL_LABEL_LENGTH, "button");
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const unavailable = disabledByAuthoring(disabled, rootStyle, rest.semantics);
  const visualClassName = mergeUIClassName(
    rootStyle?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-button"] : undefined,
    unavailable ? "dim fg-muted" : undefined,
  );
  return NativeView(
    cleanProps({
      ...rest,
      children: applyPartStyleToChild(children, partStyles?.content),
      className: mergeUIClassName(
        mergeUIClassName(visualClassName, sourceClassName),
        partStyles?.root?.className,
      ),
      label: safeLabel,
      style: mergeInteraction(
        mergeLayout(rootStyle, {
          direction: rootStyle?.layout?.direction ?? "row",
          width: rootStyle?.layout?.width ?? fraction(1),
          overflow: rootStyle?.layout?.overflow ?? "clip",
        }),
        { disabled: unavailable, focusable: true },
      ),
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

export const Text: CatalogueComponent<TextProps> = (props: TextProps): UIElement => {
  const { tone = "default", ...rest } = props;
  const style =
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
  return NativeText(cleanProps({ ...rest, style }));
};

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
      style: mergeInteraction(inputStyle, { disabled: unavailable, focusable: true }),
      semantics: inputSemantics(rest.semantics, value, label, unavailable, description),
      bindings: inputBindings(rest.bindings, multiline, unavailable),
    }),
  );
  return controller === undefined ? element : retainInputController(element, controller, multiline);
};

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
    unavailable ? "dim fg-muted" : undefined,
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

export interface SwitchProps extends UICommonProps {
  readonly label?: string;
  readonly checked?: boolean;
  readonly disabled?: boolean;
  /** Loading switches retain their state but cannot be activated. */
  readonly loading?: boolean;
  /** Bounded validation text included in the control's accessible description. */
  readonly error?: string;
  /** Terminal columns supplied to the native text layout boundary. */
  readonly columns?: number;
  /** Unicode width profile supplied to the native text layout boundary. */
  readonly unicodeProfile?: UnicodeProfileId;
  readonly commandId?: string;
}

/** A controlled on/off switch with a text fallback that survives no-colour hosts. */
export const Switch: CatalogueComponent<SwitchProps> = (props: SwitchProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Switch(resolvedProps));
  }
  const {
    children,
    className: sourceClassName,
    label = "switch",
    checked = false,
    disabled = false,
    loading = false,
    error: sourceError,
    columns,
    unicodeProfile,
    commandId = "switch.toggle",
    ...rest
  } = props;
  const safeLabel = boundedText(label, MAX_CONTROL_LABEL_LENGTH, "switch");
  const error = normalizeMessage(sourceError, MAX_CONTROL_ERROR_LENGTH);
  const unavailable = loading || disabledByAuthoring(disabled, rest.style, rest.semantics);
  const visualClassName = mergeUIClassName(
    rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-switch"] : undefined,
    unavailable ? "dim fg-muted" : undefined,
  );
  const state = loading ? "loading" : checked ? "on" : "off";
  const description = descriptionFor(rest.semantics?.description, loading, error);
  const suffix = loading ? "" : error === undefined ? "" : ` error: ${error}`;
  const text = fitColumns(
    `[${state}] ${safeLabel}${suffix}`,
    boundedColumns(columns),
    unicodeProfile,
  );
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
          ...(description === undefined ? {} : { description }),
          state: { ...rest.semantics?.state, checked, disabled: unavailable },
          value: rest.semantics?.value ?? state,
        },
        "switch",
        safeLabel,
      ),
      bindings:
        rest.bindings === undefined
          ? actionBindings(commandId, `toggle ${safeLabel}`, unavailable, ["Enter", " "])
          : unavailable
            ? disableBindings(rest.bindings)
            : rest.bindings,
    }),
  );
};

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
  const state = disabled ? "dim fg-muted" : readOnly ? "dim" : undefined;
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
