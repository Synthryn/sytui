import { watchHandlerProps } from "../../handler-errors.ts";
import { omitUndefined } from "../../runtime/optional.ts";
import {
  createElement,
  useContext,
  useEffect,
  useId,
  useMemo,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { useTooltipTriggerState } from "../shared/lazy-stately.ts";
import type { TooltipTriggerProps, TooltipTriggerState } from "react-stately";
import { focusHostOf, instanceOfHandle, type DirectHandle } from "../../react/index.ts";
import { ButtonContext, type ButtonProps } from "../button/button.ts";
import { LinkContext } from "../link/link.ts";
import { ToggleButtonContext } from "../toggle-button/toggle-button.ts";
import type { StateEvent } from "../shared/events.ts";
import {
  Provider,
  provide,
  type ContextValue,
  type ProvidedValue,
  type SlottedValue,
} from "../shared/slots.ts";
import { mergeProps, mergeRefs, useHandleRef } from "../shared/utils.ts";
import { TooltipContext, type TooltipProps } from "./tooltip.ts";
import { TooltipTriggerStateContext } from "./tooltip-state.ts";

export const DEFAULT_TOOLTIP_DELAY = 500;
/** Time for the pointer to travel from the trigger onto the tooltip. */
const DEFAULT_TOOLTIP_CLOSE_DELAY = 200;

export interface TooltipTriggerComponentProps extends Omit<TooltipTriggerProps, "delay"> {
  /** Milliseconds of hover before the tooltip shows. Default 500. Focus shows it at once. */
  delay?: number;
  /** Milliseconds before it hides after the pointer leaves. Default 200. */
  closeDelay?: number;
  /** A trigger (`Button`, `ToggleButton` or `Link`), then the `Tooltip`. */
  children?: ReactNode;
}

export type TriggerProps = Pick<
  ButtonProps,
  "id" | "aria-describedby" | "onHoverStart" | "onHoverEnd" | "onFocus" | "onBlur" | "onPressStart"
> & { ref?: ButtonProps["ref"] };

function isSlotted<Value>(value: SlottedValue<Value> | Value): value is SlottedValue<Value> {
  return (
    typeof value === "object" && value !== null && "slots" in value && value.slots !== undefined
  );
}

/** `extra` merged under whatever a trigger context above (a `DialogTrigger`, a `Dialog`) already gives its buttons. */
export function mergeTrigger<Props extends TriggerProps>(
  outer: ContextValue<Props, DirectHandle>,
  extra: Props,
): ContextValue<Props, DirectHandle> {
  const merge = (own: (Props & { ref?: Ref<DirectHandle> | undefined }) | undefined): Props => {
    const merged = mergeProps(extra, own ?? {});
    return { ...merged, ref: mergeRefs(extra.ref, own?.ref) };
  };
  if (outer === null || outer === undefined) return extra;
  if (isSlotted(outer)) {
    const slots: Record<string | symbol, Props> = {};
    for (const key of Reflect.ownKeys(outer.slots ?? {})) slots[key] = merge(outer.slots?.[key]);
    return { ...outer, slots };
  }
  return merge(outer);
}

/** Escape closes an open tooltip wherever focus is; scrolling what holds its trigger does too. */
export function useDismiss(
  triggerRef: RefObject<DirectHandle | null>,
  state: Pick<TooltipTriggerState, "isOpen" | "close">,
): void {
  useEffect(() => {
    const handle = triggerRef.current;
    const instance = !state.isOpen || handle === null ? undefined : instanceOfHandle(handle);
    if (instance === undefined) return undefined;
    const host = focusHostOf(instance);
    const stopScroll = host?.subscribeScroll((scrolled) => {
      let at = instance.parent;
      while (at !== null && at !== scrolled) at = at.parent;
      if (at !== null) state.close(true);
    });
    const stopKeys = host?.subscribeKey((event) => {
      if (event.phase === "release" || event.key.toLowerCase() !== "escape") return;
      state.close(true);
      event.consume();
    });
    return () => {
      stopScroll?.();
      stopKeys?.();
    };
  });
}

/**
 * Hover shows the tooltip after `delay`, keyboard focus at once; leave, blur, a press or Escape
 * hide it. The trigger reports it through `aria-describedby`.
 */
export function TooltipTrigger(given: TooltipTriggerComponentProps): ReactElement {
  const props = watchHandlerProps(given);
  const { isDisabled = false, trigger = "hover", shouldCloseOnPress = true } = props;
  const state = useTooltipTriggerState({
    ...props,
    delay: props.delay ?? DEFAULT_TOOLTIP_DELAY,
    closeDelay: props.closeDelay ?? DEFAULT_TOOLTIP_CLOSE_DELAY,
  });
  const triggerRef = useHandleRef();
  const id = useId();
  const tooltipId = useId();
  useEffect(() => {
    if (isDisabled && state.isOpen) state.close(true);
  });
  useDismiss(triggerRef, state);
  const buttonOuter = useContext(ButtonContext);
  const toggleOuter = useContext(ToggleButtonContext);
  const linkOuter = useContext(LinkContext);
  const triggerProps: TriggerProps = omitUndefined({
    id,
    ref: triggerRef,
    "aria-describedby": state.isOpen ? tooltipId : undefined,
    onHoverStart: () => {
      if (!isDisabled && trigger !== "focus") state.open(false);
    },
    onHoverEnd: () => {
      if (trigger !== "focus") state.close();
    },
    onFocus: (event: StateEvent) => {
      if (!isDisabled && event.focusVisible === true) state.open(true);
    },
    onBlur: () => state.close(true),
    onPressStart: () => {
      if (shouldCloseOnPress) state.close(true);
    },
  });
  const tooltipProps: TooltipProps = useMemo(
    () => ({ id: tooltipId, triggerRef }),
    [tooltipId, triggerRef],
  );
  const values: ProvidedValue[] = [
    provide(TooltipTriggerStateContext, state),
    provide(ButtonContext, mergeTrigger(buttonOuter, triggerProps)),
    provide(ToggleButtonContext, mergeTrigger(toggleOuter, triggerProps)),
    provide(LinkContext, mergeTrigger(linkOuter, triggerProps)),
    provide(TooltipContext, tooltipProps),
  ];
  return createElement(Provider, { values }, props.children);
}
