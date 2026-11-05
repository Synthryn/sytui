import type { CatalogueComponent, UIPartStyles } from "./component-types.ts";
import { View as NativeView, type UIChild, type UICommonProps, type UIElement } from "@sytui/jsx";
import type { UnicodeProfileId } from "@sytui/core";
import {
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  cells,
  withRole,
} from "./component-helpers.ts";
import {
  actionBindings,
  applyPartStyle,
  applyPartStyleToChild,
  cleanProps,
} from "./component-utils.ts";
import { Text } from "./controls.ts";
import { Icon } from "./icon.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { withResponsiveColumns } from "./responsive.ts";
import { boundedText } from "./catalogue-phase2-shared.ts";

const DEFAULT_COLUMNS = 80;
const MAX_COLUMNS = 32_768;
const MAX_LABEL_LENGTH = 4_096;
const MAX_ERROR_LENGTH = 4_096;

/** Caller-owned styling for the checkbox surface and its text content. */
export type CheckboxPartStyles = UIPartStyles<"root" | "content">;

export interface CheckboxProps extends UICommonProps {
  readonly label?: string;
  /** Controlled state. `defaultChecked` supplies the initial uncontrolled projection. */
  readonly checked?: boolean;
  readonly defaultChecked?: boolean;
  /** Render the explicit mixed state; it takes precedence over `checked`. */
  readonly indeterminate?: boolean;
  readonly disabled?: boolean;
  /** Loading controls stay visible but cannot be activated until ready. */
  readonly loading?: boolean;
  /** A bounded message rendered after the label and exposed to assistive output. */
  readonly error?: string;
  /** Keep the state marker readable when colour is unavailable. */
  readonly noColor?: boolean;
  /** Terminal columns supplied to the native text layout boundary. */
  readonly columns?: number;
  /** Unicode width profile supplied to the native text layout boundary. */
  readonly unicodeProfile?: UnicodeProfileId;
  readonly commandId?: string;
  readonly partStyles?: CheckboxPartStyles;
}

/** A text-first checkbox with explicit tri-state semantics and portable activation. */
export const Checkbox: CatalogueComponent<CheckboxProps> = (props: CheckboxProps): UIElement => {
  const columns = props.columns;
  if (columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Checkbox(resolvedProps));
  }
  return renderCheckbox({ ...props, columns });
};

function renderCheckbox(props: CheckboxProps & { readonly columns: number }): UIElement {
  const {
    children,
    className: sourceClassName,
    label: sourceLabel = "checkbox",
    checked,
    defaultChecked = false,
    indeterminate = false,
    disabled = false,
    loading = false,
    error: sourceError,
    noColor = false,
    columns,
    unicodeProfile,
    commandId = "checkbox.toggle",
    partStyles,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_LABEL_LENGTH, "checkbox");
  const error = normalizeMessage(sourceError, MAX_ERROR_LENGTH);
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const unavailable = checkboxUnavailable(disabled, loading, rootStyle, rest.semantics);
  const checkedState = checkboxCheckedState(checked, defaultChecked, indeterminate);
  const marker = checkboxMarker(checkedState, loading);
  // The painted box carries the state; no-colour and a caller-replaced recipe keep the `[x]` text form.
  const textForm = checkboxTextForm(noColor, rootStyle);
  const text = fitColumns(
    `${textForm ? `${marker} ` : ""}${label}${checkboxSuffix(loading, error)}`,
    boundedColumns(columns),
    unicodeProfile,
  );
  const description = descriptionFor(rest.semantics?.description, indeterminate, loading, error);
  const content = applyPartStyle(Text({ text }), partStyles?.content);
  const box = textForm ? undefined : checkboxBox(checkedState, loading);

  return NativeView(
    cleanProps({
      ...rest,
      className: checkboxClassName(
        sourceClassName,
        partStyles?.root?.className,
        rootStyle,
        unavailable,
        noColor,
      ),
      label,
      children: checkboxChildren(
        box === undefined ? [content] : [box, content],
        children,
        partStyles?.content,
      ),
      style: mergeInteraction(
        mergeLayout(rootStyle, {
          direction: rootStyle?.layout?.direction ?? "row",
          width: rootStyle?.layout?.width ?? fraction(1),
          overflow: rootStyle?.layout?.overflow ?? "clip",
        }),
        { disabled: unavailable, focusable: true },
      ),
      semantics: withRole(
        {
          ...rest.semantics,
          ...(description === undefined ? {} : { description }),
          state: { ...rest.semantics?.state, checked: checkedState, disabled: unavailable },
        },
        "checkbox",
        label,
      ),
      bindings: checkboxBindings(rest.bindings, commandId, label, unavailable),
    }),
  );
}

function checkboxUnavailable(
  disabled: boolean,
  loading: boolean,
  style: UICommonProps["style"],
  semantics: UICommonProps["semantics"],
): boolean {
  return loading || disabledByAuthoring(disabled, style, semantics);
}

function checkboxCheckedState(
  checked: boolean | undefined,
  defaultChecked: boolean,
  indeterminate: boolean,
): boolean | null {
  return indeterminate ? null : (checked ?? defaultChecked);
}

function checkboxMarker(state: boolean | null, loading: boolean): string {
  if (loading) return "[~]";
  if (state === null) return "[-]";
  return state ? "[x]" : "[ ]";
}

function checkboxSuffix(loading: boolean, error: string | undefined): string {
  if (loading) return " loading";
  return error === undefined ? "" : ` error: ${error}`;
}

function checkboxClassName(
  source: UICommonProps["className"],
  part: UICommonProps["className"],
  style: UICommonProps["style"],
  unavailable: boolean,
  noColor: boolean,
): string | undefined {
  const defaultClassName = noColor ? noColorClassName(style) : themeClassName(style);
  return mergeUIClassName(
    mergeUIClassName(
      mergeUIClassName(
        defaultClassName,
        unavailable && style?.recipe === undefined ? "dim fg-muted" : undefined,
      ),
      source,
    ),
    part,
  );
}

function themeClassName(style: UICommonProps["style"]): string | undefined {
  return style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-checkbox"] : undefined;
}

function noColorClassName(style: UICommonProps["style"]): string | undefined {
  return style?.recipe === undefined
    ? "row p-0 bold focus:inverse hover:inverse disabled:dim"
    : undefined;
}

function checkboxChildren(
  content: readonly UIElement[],
  children: UICommonProps["children"],
  part: CheckboxPartStyles["content"],
): UIChild[] {
  const own: UIChild[] = [...content];
  if (children === undefined) return own;
  const styled = applyPartStyleToChild(children, part);
  return styled === undefined ? own : [...own, styled];
}

function checkboxTextForm(noColor: boolean, style: UICommonProps["style"]): boolean {
  return noColor || style?.recipe !== undefined;
}

/** A rounded two-cell box; checked fills it with the accent and draws a vector check. */
function checkboxBox(state: boolean | null, loading: boolean): UIElement {
  const mark = loading
    ? { text: "…" }
    : state === null
      ? { icon: "minus", text: "–" }
      : state
        ? { icon: "check", text: "✓" }
        : undefined;
  const cellText = Text({ text: ` ${mark?.text ?? ""}` });
  return NativeView({
    className: `row rounded-md ${state === false || loading ? "bg-border fg-muted" : "bg-accent fg-heading"}`,
    style: {
      layout: { direction: "row", width: cells(2), height: cells(1), overflow: "clip" },
      interaction: { disabled: true, focusable: false, pointerEvents: "none" },
    },
    children:
      mark === undefined
        ? []
        : mark.icon === undefined
          ? [cellText]
          : [Icon({ name: mark.icon, cellFallback: cellText })],
  });
}

function checkboxBindings(
  source: UICommonProps["bindings"],
  commandId: string,
  label: string,
  unavailable: boolean,
): UICommonProps["bindings"] {
  if (source === undefined)
    return actionBindings(commandId, `toggle ${label}`, unavailable, ["Enter", " "]);
  return unavailable ? disableBindings(source) : source;
}

function disabledByAuthoring(
  disabled: boolean,
  style: UICommonProps["style"],
  semantics: UICommonProps["semantics"],
): boolean {
  return disabled || style?.interaction?.disabled === true || semantics?.state?.disabled === true;
}

function boundedColumns(value: number | undefined): number {
  if (value === undefined) return DEFAULT_COLUMNS;
  if (!Number.isSafeInteger(value)) return 1;
  return Math.max(1, Math.min(MAX_COLUMNS, value));
}

function normalizeMessage(value: string | undefined, maximum: number): string | undefined {
  if (value === undefined) return undefined;
  const normalized = boundedText(value, maximum, "");
  return normalized.length === 0 ? undefined : normalized;
}

function fitColumns(value: string, columns: number, profile: UnicodeProfileId | undefined): string {
  void columns;
  void profile;
  return value;
}

function descriptionFor(
  source: string | undefined,
  indeterminate: boolean,
  loading: boolean,
  error: string | undefined,
): string | undefined {
  const parts = [
    source === undefined ? undefined : boundedText(source, MAX_ERROR_LENGTH, ""),
    indeterminate ? "indeterminate" : undefined,
    loading ? "loading" : undefined,
    error === undefined ? undefined : `error: ${error}`,
  ].filter((part): part is string => part !== undefined && part.length > 0);
  return parts.length === 0 ? undefined : parts.join("; ");
}
