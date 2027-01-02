import * as React from "react";
import { watchHandlerResult } from "../../runtime/handler-result.ts";
import { createContext, useContext, useLayoutEffect, useRef, useState, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { focusAtMount } from "../../react/direct/public-instance.ts";
import type { KeyboardEvent, StateEvent } from "./events.ts";
import { useKeyboard } from "./keyboard.ts";
import { useMergedRefs, useEvent } from "./utils.ts";

/** A modal provides it: a child that takes focus on mount calls it so the modal does not move focus. */
export const AutoFocusClaimContext = createContext<(() => void) | null>(null);

export interface UseFocusRingProps {
  isDisabled?: boolean;
  onFocus?: (event: StateEvent) => void;
  onBlur?: (event: StateEvent) => void;
  /** Called with `true` on focus and `false` on blur. */
  onFocusChange?: (isFocused: boolean) => void;
}

export interface FocusRingResult {
  focusProps: {
    onFocus?: (event: StateEvent) => void;
    onBlur?: (event: StateEvent) => void;
    onFocusVisibleChange?: (event: StateEvent) => void;
  };
  isFocused: boolean;
  isFocusVisible: boolean;
}

/** `isFocusVisible` is the host's modality (any key sets it, a pointer press clears it). */
export function useFocusRing(props: UseFocusRingProps = {}): FocusRingResult {
  const { isDisabled = false } = props;
  const [state, setState] = useState({ focused: false, visible: false });
  const onFocus = useEvent((event: StateEvent): void => {
    watchHandlerResult(props.onFocus?.(event));
    watchHandlerResult(props.onFocusChange?.(true));
    setState({ focused: true, visible: event.focusVisible === true });
  });
  const onBlur = useEvent((event: StateEvent): void => {
    watchHandlerResult(props.onBlur?.(event));
    watchHandlerResult(props.onFocusChange?.(false));
    setState({ focused: false, visible: false });
  });
  // The user turned to the keys while the element was focused.
  const onFocusVisibleChange = useEvent((): void => {
    setState((current) => (current.focused ? { focused: true, visible: true } : current));
  });
  if (isDisabled && state.focused) setState({ focused: false, visible: false });
  return {
    focusProps: isDisabled ? {} : { onFocus, onBlur, onFocusVisibleChange },
    isFocused: state.focused && !isDisabled,
    isFocusVisible: state.focused && state.visible && !isDisabled,
  };
}

export interface UseFocusableProps extends UseFocusRingProps {
  autoFocus?: boolean;
  /** Keeps the element focusable by `ref.focus()` but off the Tab walk (roving focus). */
  excludeFromTabOrder?: boolean;
  onKeyDown?: (event: KeyboardEvent) => void;
  onKeyUp?: (event: KeyboardEvent) => void;
  ref?: Ref<DirectHandle> | undefined;
}

export interface FocusableProps extends FocusRingResult {
  focusableProps: Record<string, unknown>;
  ref: Ref<DirectHandle> | undefined;
  handle: { readonly current: DirectHandle | null };
}

/** `focusableProps` carries `focusable`, so it works on elements that are not pressable. */
export function useFocusable(props: UseFocusableProps = {}): FocusableProps {
  const { isDisabled = false, autoFocus = false, excludeFromTabOrder = false } = props;
  const handle = useRef<DirectHandle | null>(null);
  const claim = useContext(AutoFocusClaimContext);
  const { focusProps, isFocused, isFocusVisible } = useFocusRing(props);
  const { keyboardProps } = useKeyboard(props);
  const external = props.ref;
  const ref = useMergedRefs<DirectHandle>(handle, external);
  const focusOnMount = React.useEffectEvent(() => {
    if (!autoFocus || isDisabled) return;
    focusAtMount(handle.current);
    claim?.();
  });
  // Focus on mount only; a later change of the prop does not steal focus.
  useLayoutEffect(() => focusOnMount(), []);
  return {
    focusableProps: {
      focusable: !isDisabled,
      ...(excludeFromTabOrder ? { excludeFromTabOrder: true } : {}),
      ...(isDisabled ? { isDisabled: true } : {}),
      ...focusProps,
      ...keyboardProps,
    },
    ref,
    handle,
    isFocused,
    isFocusVisible,
    focusProps,
  };
}
