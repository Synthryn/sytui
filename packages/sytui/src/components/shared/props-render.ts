import type { CSSProperties, ReactNode } from "react";
import { useNoColor } from "../../react/root-context.ts";
import { cn } from "../../jsx/class-names.ts";

/**
 * Each value publishes a `data-*` attribute (`isHovered` -> `data-hovered`). A flag is `"true"`
 * or absent; `orientation` and `state` carry their value.
 */
export interface RenderValues {
  isHovered?: boolean;
  isPressed?: boolean;
  isFocused?: boolean;
  isFocusVisible?: boolean;
  isFocusWithin?: boolean;
  isDisabled?: boolean;
  isSelected?: boolean;
  isIndeterminate?: boolean;
  isInvalid?: boolean;
  isReadOnly?: boolean;
  isRequired?: boolean;
  isEmpty?: boolean;
  isDragging?: boolean;
  isDropTarget?: boolean;
  isPending?: boolean;
  isCurrent?: boolean;
  orientation?: "horizontal" | "vertical";
  state?: string;
}

const FLAG_ATTRIBUTES = [
  ["isHovered", "data-hovered"],
  ["isPressed", "data-pressed"],
  ["isFocused", "data-focused"],
  ["isFocusVisible", "data-focus-visible"],
  ["isFocusWithin", "data-focus-within"],
  ["isDisabled", "data-disabled"],
  ["isSelected", "data-selected"],
  ["isIndeterminate", "data-indeterminate"],
  ["isInvalid", "data-invalid"],
  ["isReadOnly", "data-readonly"],
  ["isRequired", "data-required"],
  ["isEmpty", "data-empty"],
  ["isDragging", "data-dragging"],
  ["isDropTarget", "data-drop-target"],
  ["isPending", "data-pending"],
] as const satisfies readonly (readonly [keyof RenderValues, `data-${string}`])[];

export type DataAttributes = Partial<Record<`data-${string}`, string>>;

export function dataAttrs(values: RenderValues): DataAttributes {
  const attributes: DataAttributes = {};
  for (const [name, attribute] of FLAG_ATTRIBUTES) {
    if (values[name] === true) attributes[attribute] = "true";
  }
  if (values.orientation !== undefined) attributes["data-orientation"] = values.orientation;
  if (values.state !== undefined && values.state !== "") attributes["data-state"] = values.state;
  return attributes;
}

export type ClassNameProp<Values> =
  | string
  | ((values: Values & { defaultClassName: string | undefined }) => string);

export type StyleProp<Values> =
  | CSSProperties
  | ((values: Values & { defaultStyle: CSSProperties | undefined }) => CSSProperties);

export type ChildrenProp<Values> =
  | ReactNode
  | ((values: Values & { defaultChildren: ReactNode | undefined }) => ReactNode);

export interface RenderProps<Values> {
  className?: ClassNameProp<Values>;
  style?: StyleProp<Values>;
  children?: ChildrenProp<Values>;
}

function isRenderFunction<T, U>(
  value: T | ((renderProps: U) => T),
): value is (renderProps: U) => T {
  return typeof value === "function";
}

/** What a render prop gives for `renderProps`. A function is taken for the render function. */
function resolveRenderProp<T, U>(value: T | ((renderProps: U) => T), renderProps: U): T {
  return isRenderFunction<T, U>(value) ? value(renderProps) : value;
}

/**
 * One render function out of a render prop (`className`, `style` or `children`), a plain value or a
 * function of the component's state: `wrap` gets what the prop gives for that state.
 *
 * The result is always a function, so as a `className` it replaces the component's default classes,
 * also when the prop was a string that would have added to them; `values.defaultClassName` holds
 * them for `wrap` to keep.
 */
export function composeRenderProps<T, U, V extends T>(
  value: T extends unknown ? T | ((renderProps: U) => V) : never,
  wrap: (prevValue: T, renderProps: U) => V,
): (renderProps: U) => V {
  return (renderProps) =>
    wrap(resolveRenderProp<T, U>(value, renderProps), renderProps);
}

export interface UseRenderPropsInput<Values extends RenderValues> {
  className?: ClassNameProp<Values> | undefined;
  style?: StyleProp<Values> | undefined;
  children?: ChildrenProp<Values> | undefined;
  /** The component's default utilities. A `className` string adds to them and wins; a function replaces them. */
  defaultClassName?: string;
  defaultStyle?: CSSProperties;
  defaultChildren?: ReactNode;
  /** The element draws its own caret, so no colourless focus underline (a text input). */
  hasCaret?: boolean;
  values: Values;
}

/** The author's `data-*` scalars. Not `aria-*`: each component places its own label. */
export function forwardedAttributes(props: object): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const [name, value] of Object.entries(props)) {
    if (!name.startsWith("data-")) continue;
    const text = attributeValue(value);
    if (text !== undefined) out[name] = text;
  }
  return out;
}

export interface ResolvedRenderProps extends DataAttributes {
  className: string | undefined;
  style: CSSProperties | undefined;
  children: ReactNode;
}

export function useRenderProps<Values extends RenderValues>(
  input: UseRenderPropsInput<Values>,
): ResolvedRenderProps {
  const { values, defaultClassName, defaultStyle, defaultChildren } = input;
  const { className, style, children } = input;
  const cue = monochromeCue(values, useNoColor(), input.hasCaret === true);
  const authored =
    typeof className === "function"
      ? className({ ...values, defaultClassName })
      : className === undefined
        ? defaultClassName
        : cn(defaultClassName, className);
  return {
    className: cue === "" ? authored : authored === undefined ? cue : `${authored} ${cue}`,
    style:
      typeof style === "function" ? style({ ...values, defaultStyle }) : (style ?? defaultStyle),
    children:
      typeof children === "function"
        ? children({ ...values, defaultChildren })
        : (children ?? defaultChildren),
    ...forwardedAttributes(input),
    ...dataAttrs(values),
  };
}

/** Without colour, state is carried by emphasis: inverse, underline, dim. */
function monochromeCue(values: RenderValues, noColor: boolean, hasCaret: boolean): string {
  if (!noColor) return "";
  const cues: string[] = [];
  if (values.isSelected === true || values.isIndeterminate === true || values.isCurrent === true) {
    cues.push("inverse");
  }
  if (values.isFocusVisible === true && !hasCaret) cues.push("underline");
  if (values.isDisabled === true) cues.push("dim");
  return cues.join(" ");
}

const INTRINSIC_KEYS: ReadonlySet<string> = new Set([
  "id",
  "dir",
  "rawInterrupt",
  "rawPaste",
  "role",
  "className",
  "style",
  "children",
  "ref",
  "tabIndex",
  "focusable",
  "pointerEvents",
  "hitSlop",
  "collectionItem",
  "isDisabled",
  "isInvalid",
  "excludeFromTabOrder",
]);

const HANDLER = /^on[A-Z]/u;

/** A value an `aria-*`/`data-*` attribute can carry; numbers become strings (the host rejects fractions). */
function attributeValue(value: unknown): string | boolean | undefined {
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

/**
 * The allow-list of props that may reach a native element: any other prop is committed as a native
 * property, and a fractional number, array or object throws there.
 */
export function toIntrinsicProps(
  props: Readonly<Record<string, unknown>>,
  extra: readonly string[] = [],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of Object.keys(props)) {
    const value = props[name];
    if (value === undefined) continue;
    if (name.startsWith("aria-") || name.startsWith("data-")) {
      const text = attributeValue(value);
      // A set data attribute is "true"; an unset one is absent, never "false" (presence is the variant).
      if (text !== undefined && !(text === false && name.startsWith("data-"))) out[name] = text;
    } else if (HANDLER.test(name)) {
      if (typeof value === "function") out[name] = value;
    } else if (INTRINSIC_KEYS.has(name) || extra.includes(name)) {
      if (name !== "children" || typeof value !== "function") out[name] = value;
    }
  }
  return out;
}
