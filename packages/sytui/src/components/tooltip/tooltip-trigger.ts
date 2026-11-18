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
} from "react";
import { useTooltipTriggerState } from "react-stately/useTooltipTriggerState";
import type { TooltipTriggerProps } from "react-stately";
import type { DirectHandle } from "../../react/index.ts";
import { ButtonContext, type ButtonProps } from "../button/button.ts";
import { LinkContext } from "../link/link.ts";
import { ToggleButtonContext } from "../toggle-button/toggle-button.ts";
import type { KeyboardEvent, StateEvent } from "../shared/events.ts";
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

/** Terminal pacing: a tooltip appears after half a second of hover and goes at once. */
export const DEFAULT_TOOLTIP_DELAY = 500;
const DEFAULT_TOOLTIP_CLOSE_DELAY = 0;

export interface TooltipTriggerComponentProps extends Omit<TooltipTriggerProps, "delay"> {
  /** Milliseconds of hover before the tooltip shows. Default 500. Focus shows it at once. */
  delay?: number;
  /** Milliseconds before it hides after the pointer leaves. Default 0. */
  closeDelay?: number;
  /** A trigger (`Button`, `ToggleButton` or `Link`), then the `Tooltip`. */
  children?: ReactNode;
}

/** The props a trigger takes from the tooltip: every trigger component shares these. */
type TriggerProps = Pick<
  ButtonProps,
  | "id"
  | "aria-describedby"
  | "onHoverStart"
  | "onHoverEnd"
  | "onFocus"
  | "onBlur"
  | "onPressStart"
  | "onKeyDown"
> & { ref?: ButtonProps["ref"] };

function isSlotted<Value>(value: SlottedValue<Value> | Value): value is SlottedValue<Value> {
  return (
    typeof value === "object" && value !== null && "slots" in value && value.slots !== undefined
  );
}

/** `extra` merged under whatever a trigger context above (a `DialogTrigger`, a `Dialog`) already gives its buttons. */
function mergeTrigger<Props extends TriggerProps>(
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

/**
 * Connects a trigger to the `Tooltip` beside it. Hovering the trigger shows the tooltip after
 * `delay` (after the first one, the next show at once while the warm-up lasts), keyboard focus on
 * it shows it at once, and it hides on leave (after `closeDelay`), blur, a press, or Escape. The
 * trigger reports the open tooltip through `aria-describedby`.
 */
export function TooltipTrigger(props: TooltipTriggerComponentProps): ReactElement {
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
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "escape" && state.isOpen) state.close(true);
      else event.continuePropagation();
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
