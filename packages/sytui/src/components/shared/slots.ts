import { watchHandlerProps } from "../../handler-errors.ts";
import {
  createContext,
  createElement,
  useContext,
  type Context,
  type ReactNode,
  type Ref,
} from "react";
import { mergeProps, useMergedRefs } from "./utils.ts";

/** The `slot` value a component without a `slot` prop reads; a context that names slots adds `[DEFAULT_SLOT]` to allow the bare component. */
export const DEFAULT_SLOT: unique symbol = Symbol("default slot");

export interface SlottedValue<Value> {
  slots?: Readonly<Record<string | symbol, Value>>;
}

export type SlottedContextValue<Value> = SlottedValue<Value> | Value | null | undefined;

export type ContextValue<Props, RefValue> = SlottedContextValue<
  Props & { ref?: Ref<RefValue> | undefined }
>;

export function createSlotContext<Props, RefValue>(): Context<ContextValue<Props, RefValue>> {
  return createContext<ContextValue<Props, RefValue>>(null);
}

/** `slot={null}` opts out of the context; an unknown slot name throws. */
export function useSlottedContext<Value>(
  context: Context<SlottedContextValue<Value>>,
  slot?: string | null,
): Value | null | undefined {
  const value = useContext(context);
  if (slot === null) return null;
  if (value !== null && value !== undefined && typeof value === "object" && "slots" in value) {
    const slots = value.slots;
    if (slots !== undefined) {
      const key = slot ?? DEFAULT_SLOT;
      if (!Object.hasOwn(slots, key)) {
        const valid = Object.keys(slots).map((name) => `"${name}"`);
        throw new Error(
          `Invalid slot "${String(slot)}". ` +
            (valid.length > 0
              ? `Valid slot names are ${valid.join(", ")}.`
              : "This context has no named slots."),
        );
      }
      return slots[key];
    }
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a value without `slots` is the props themselves
  return value as Value | null | undefined;
}

/**
 * Merges the props of the nearest slot context under the component's own: handlers chain,
 * `className` concatenates, `style` merges, everything else the component sets wins.
 * Returns the merged props and one ref that fills the context's ref and the props' own `ref`.
 */
export function useContextProps<
  Props extends { slot?: string | null | undefined; ref?: Ref<RefValue> | undefined },
  RefValue,
  ContextProps extends object = Props,
>(
  props: Props,
  context: Context<ContextValue<ContextProps, RefValue>>,
): [Props & Partial<ContextProps>, Ref<RefValue> | undefined] {
  const { ref } = props;
  const { ref: contextRef, ...rest } = { ...useSlottedContext(context, props.slot) };
  const merged = watchHandlerProps(mergeProps(rest, props));
  const mergedRef = useMergedRefs(contextRef, ref);
  return [merged, mergedRef];
}

export interface ProvidedValue {
  readonly wrap: (children: ReactNode) => ReactNode;
}

export function provide<Value>(context: Context<Value>, value: Value): ProvidedValue {
  return { wrap: (children) => createElement(context.Provider, { value }, children) };
}

/** Nests the provided values around `children`; the first is outermost. */
export function Provider({
  values,
  children,
}: {
  values: readonly ProvidedValue[];
  children?: ReactNode;
}): ReactNode {
  return values.toReversed().reduce<ReactNode>((tree, entry) => entry.wrap(tree), children);
}
