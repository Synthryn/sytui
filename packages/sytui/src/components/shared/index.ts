/**
 * The contract every component is built on. Components compose these and never reach into the
 * host directly:
 *
 * - render props: `useRenderProps` resolves `className`/`style`/`children` functions and adds the
 *   `data-*` attribute of every set render value (`dataAttrs`); `toIntrinsicProps` is the one
 *   allow-list between component props and host props.
 * - interaction: `usePress`, `useHover`, `useFocusable`/`useFocusRing`, `useKeyboard`.
 * - focus: `FocusScope`, `useFocusManager` over the host focus walkers.
 * - fields: `useField`/`useLabel`, `FieldContext`; slots: `createSlotContext`, `useContextProps`, `Provider`.
 * - theme: the token vocabulary of default class names (`tokens.ts`).
 */
export { chain, mergeProps, mergeRefs, useEvent } from "./utils.ts";
export type {
  DirectHandle,
  KeyboardEvent,
  PointerEvent,
  PressEvent,
  StateEvent,
} from "./events.ts";
export {
  dataAttrs,
  toIntrinsicProps,
  useRenderProps,
  type ChildrenProp,
  type ClassNameProp,
  type DataAttributes,
  type RenderProps,
  type RenderValues,
  type ResolvedRenderProps,
  type StyleProp,
  type UseRenderPropsInput,
} from "./props-render.ts";
export { usePress, type PressProps, type PressResult, type UsePressProps } from "./press.ts";
export { useHover, type HoverResult, type UseHoverProps } from "./hover.ts";
export { useKeyboard, type KeyboardResult, type UseKeyboardProps } from "./keyboard.ts";
export {
  useFocusable,
  useFocusRing,
  type FocusableProps,
  type FocusRingResult,
  type UseFocusableProps,
  type UseFocusRingProps,
} from "./focus.ts";
export {
  FocusScope,
  useFocusManager,
  useFocusManagerRef,
  type FocusManager,
  type FocusManagerOptions,
  type FocusScopeProps,
} from "./focus-scope.ts";
export {
  useStepperRepeat,
  REPEAT_DELAY_MS,
  REPEAT_INTERVAL_MS,
  type StepperRepeat,
  type UseStepperRepeatProps,
} from "./stepper-repeat.ts";
export {
  FieldContext,
  useField,
  useFieldSlot,
  useLabel,
  type FieldContextValue,
  type FieldResult,
  type FieldSlot,
  type LabelResult,
  type UseFieldProps,
  type UseLabelProps,
} from "./field.ts";
export {
  DEFAULT_SLOT,
  createSlotContext,
  Provider,
  provide,
  type ProvidedValue,
  useContextProps,
  useSlottedContext,
  type ContextValue,
  type SlottedContextValue,
  type SlottedValue,
} from "./slots.ts";
export {
  COMPONENT_TOKENS,
  DEFAULT_COMPONENT_THEME,
  componentThemeCss,
  type ComponentToken,
} from "./tokens.ts";
export { DEMO_REGION, type ComponentDoc, type ComponentGroup } from "./doc.ts";
