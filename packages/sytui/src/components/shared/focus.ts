import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  useEffectEvent,
} from "react";
import type { DirectHandle } from "../../react/index.ts";
import type { KeyboardEvent, StateEvent } from "./events.ts";
import { useKeyboard } from "./keyboard.ts";
import { useMergedRefs, useEvent } from "./utils.ts";

/**
 * Provided by a modal: a descendant with `autoFocus` calls it when it takes focus on mount,
 * so the modal leaves focus there instead of moving it to its `initialFocus` or first control.
 */
export const AutoFocusClaimContext = createContext<(() => void) | null>(null);

export interface UseFocusRingProps {
  isDisabled?: boolean;
  onFocus?: (event: StateEvent) => void;
  onBlur?: (event: StateEvent) => void;
  /** Called with `true` on focus and `false` on blur. */
  onFocusChange?: (isFocused: boolean) => void;
}

export interface FocusRingResult {
  /** Spread on the host element. */
  focusProps: {
    onFocus?: (event: StateEvent) => void;
    onBlur?: (event: StateEvent) => void;
  };
  isFocused: boolean;
  /** Focused by keyboard modality: the host reports it on the focus event. */
  isFocusVisible: boolean;
}

/**
 * Focus state over the host's `onFocus`/`onBlur`. `isFocusVisible` is the host's own modality
 * (set by any key, cleared by a pointer press), never re-derived here. A disabled element
 * reports no focus.
 */
export function useFocusRing(props: UseFocusRingProps = {}): FocusRingResult {
  const { isDisabled = false } = props;
  const [state, setState] = useState({ focused: false, visible: false });
  const onFocus = useEvent((event: StateEvent): void => {
    props.onFocus?.(event);
    props.onFocusChange?.(true);
    setState({ focused: true, visible: event.focusVisible === true });
  });
  const onBlur = useEvent((event: StateEvent): void => {
    props.onBlur?.(event);
    props.onFocusChange?.(false);
    setState({ focused: false, visible: false });
  });
  if (isDisabled && state.focused) setState({ focused: false, visible: false });
  return {
    focusProps: isDisabled ? {} : { onFocus, onBlur },
    isFocused: state.focused && !isDisabled,
    isFocusVisible: state.focused && state.visible && !isDisabled,
  };
}

export interface UseFocusableProps extends UseFocusRingProps {
  /** Focus the element when it mounts. */
  autoFocus?: boolean;
  /** Keeps the element focusable by `ref.focus()` but off the Tab walk (roving focus). */
  excludeFromTabOrder?: boolean;
  onKeyDown?: (event: KeyboardEvent) => void;
  onKeyUp?: (event: KeyboardEvent) => void;
  /** The caller's own ref, merged with the one returned. */
  ref?: Ref<DirectHandle> | undefined;
}

export interface FocusableProps extends FocusRingResult {
  /** Spread on the host element; focus handlers, key handlers, `focusable`, `excludeFromTabOrder`, `isDisabled`. */
  focusableProps: Record<string, unknown>;
  /** Attach to the host element: it fills the caller's ref as well. */
  ref: Ref<DirectHandle> | undefined;
  /** The handle once mounted, for `focus()`. */
  handle: { readonly current: DirectHandle | null };
}

/**
 * Makes the host element focusable and reports its focus: `focusableProps` is the whole
 * surface (it carries `focusable`, so it also works on elements that are not pressable).
 */
export function useFocusable(props: UseFocusableProps = {}): FocusableProps {
  const { isDisabled = false, autoFocus = false, excludeFromTabOrder = false } = props;
  const handle = useRef<DirectHandle | null>(null);
  const claim = useContext(AutoFocusClaimContext);
  const { focusProps, isFocused, isFocusVisible } = useFocusRing(props);
  const { keyboardProps } = useKeyboard(props);
  const external = props.ref;
  const ref = useMergedRefs<DirectHandle>(handle, external);
  const focusOnMount = useEffectEvent(() => {
    if (!autoFocus || isDisabled) return;
    handle.current?.focus();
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
