import type { CSSProperties, ReactNode } from "react";
import { useNoColor } from "../../react/root-context.ts";

/**
 * The render props every component exposes, and the `data-*` attribute each one publishes
 * on the root element (`isHovered` -> `data-hovered`). A flag is `"true"` when set and
 * absent when not, so `data-[hovered]:` (presence) selects it. `orientation` and `state`
 * carry their value (`data-[state=open]:`).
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

/** The `data-*` attributes of render values: only the set ones, flags as `"true"`. */
export function dataAttrs(values: RenderValues): DataAttributes {
  const attributes: DataAttributes = {};
  for (const [name, attribute] of FLAG_ATTRIBUTES) {
    if (values[name] === true) attributes[attribute] = "true";
  }
  if (values.orientation !== undefined) attributes["data-orientation"] = values.orientation;
  if (values.state !== undefined && values.state !== "") attributes["data-state"] = values.state;
  return attributes;
}

/** `className` of a component: a string replaces the defaults, a function computes the class. */
export type ClassNameProp<Values> =
  | string
  | ((values: Values & { defaultClassName: string | undefined }) => string);

/** `style` of a component: flat declarations, or a function of the render props. */
export type StyleProp<Values> =
  | CSSProperties
  | ((values: Values & { defaultStyle: CSSProperties | undefined }) => CSSProperties);

/** `children` of a component: nodes, or a function of the render props. */
export type ChildrenProp<Values> =
  | ReactNode
  | ((values: Values & { defaultChildren: ReactNode | undefined }) => ReactNode);

/** The props every styled component accepts. Extend with the component's own. */
export interface RenderProps<Values> {
  className?: ClassNameProp<Values>;
  style?: StyleProp<Values>;
  children?: ChildrenProp<Values>;
}

/**
 * `className`/`style`/`children` accept `undefined` because callers forward the author's optional
 * props as they are; `undefined` means "not authored" and falls back to the defaults below.
 */
export interface UseRenderPropsInput<Values extends RenderValues> {
  className?: ClassNameProp<Values> | undefined;
  style?: StyleProp<Values> | undefined;
  children?: ChildrenProp<Values> | undefined;
  /** The component's default utilities; replaced by the user's `className`. */
  defaultClassName?: string;
  defaultStyle?: CSSProperties;
  defaultChildren?: ReactNode;
  /** The element draws its own caret, so no colourless focus underline (a text input). */
  hasCaret?: boolean;
  values: Values;
}

/**
 * The `data-*` scalars the author set (a `data-testid` for a frame observer or a test to find the
 * element by). Not `aria-*`: a label belongs to the control a component names, and each component
 * places its own.
 */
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

/**
 * The one place `className`/`style`/`children` functions are resolved. Spread the result on
 * the root host element; it includes the `data-*` attributes of `values`.
 */
export function useRenderProps<Values extends RenderValues>(
  input: UseRenderPropsInput<Values>,
): ResolvedRenderProps {
  const { values, defaultClassName, defaultStyle, defaultChildren } = input;
  const { className, style, children } = input;
  const cue = monochromeCue(values, useNoColor(), input.hasCaret === true);
  const authored =
    typeof className === "function"
      ? className({ ...values, defaultClassName })
      : (className ?? defaultClassName);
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

/**
 * Without colour a selected, focused or disabled element would paint like an idle one, so the
 * state is carried by emphasis: selected or mixed inverts, keyboard focus underlines, disabled dims.
 */
function monochromeCue(values: RenderValues, noColor: boolean, hasCaret: boolean): string {
  if (!noColor) return "";
  const cues: string[] = [];
  if (values.isSelected === true || values.isIndeterminate === true) cues.push("inverse");
  if (values.isFocusVisible === true && !hasCaret) cues.push("underline");
  if (values.isDisabled === true) cues.push("dim");
  return cues.join(" ");
}

const INTRINSIC_KEYS: ReadonlySet<string> = new Set([
  "id",
  "role",
  "className",
  "style",
  "children",
  "ref",
  "tabIndex",
  "focusable",
  "pointerEvents",
  "hitSlop",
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
 * The props that may reach a native element. Every non-reserved intrinsic prop is committed
 * as a native property, and a fractional number, array or object throws there, so components
 * never spread their props: they pass them through this allow-list (plus `extra` names).
 * Kept: `id`, `role`, `className`, `style`, `children` (not a function), `ref`, focus and
 * `isDisabled`/`isInvalid`, `on*` functions, and `aria-*`/`data-*` scalars (numbers as text).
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
