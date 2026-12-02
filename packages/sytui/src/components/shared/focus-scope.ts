import {
  createContext,
  createElement,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type Ref,
  useEffectEvent,
} from "react";
import { instanceOfHandle, type DirectHandle, type DirectInstance } from "../../react/index.ts";
import {
  DirectFocusContext,
  focusFirst,
  focusLast,
  focusNext,
  focusPrevious,
  getFocused,
  type DirectFocusMoveOptions,
} from "../../direct-focus.ts";
import { isTabStop } from "../../direct-interaction-props.ts";
import type { DirectKeyEvent } from "../../direct-events.ts";
import { useMergedRefProp } from "./utils.ts";

export type FocusManagerOptions = DirectFocusMoveOptions;

/** Moves focus between the focusable elements of a scope; each returns the element it focused. */
export interface FocusManager {
  focusNext(options?: FocusManagerOptions): DirectHandle | null;
  focusPrevious(options?: FocusManagerOptions): DirectHandle | null;
  focusFirst(options?: FocusManagerOptions): DirectHandle | null;
  focusLast(options?: FocusManagerOptions): DirectHandle | null;
  /**
   * The element that holds focus now, null when none does. Read it before a sheet opens to give
   * focus back to the opener when it closes: `getFocused()?.focus()`.
   */
  getFocused(): DirectHandle | null;
}

const FocusManagerContext = createContext<FocusManager | null>(null);

/** Whether Tab walks onto the element; the `accept` filter of a contained scope. */
export function tabStop(handle: DirectHandle): boolean {
  const instance = instanceOfHandle(handle);
  return instance !== undefined && isTabStop(instance);
}

/** Whether the subtree of `root` holds an element Tab walks onto. */
export function hasTabStop(root: DirectHandle | null): boolean {
  const start = root === null ? undefined : instanceOfHandle(root);
  const visit = (node: DirectInstance): boolean =>
    node.hidden
      ? false
      : (node !== start && node.kind !== "scope" && isTabStop(node)) || node.children.some(visit);
  return start !== undefined && visit(start);
}

/** Whether the element holding focus is `root` or inside it. */
export function holdsFocus(root: DirectHandle | null): boolean {
  const focused = getFocused();
  const start = root === null ? undefined : instanceOfHandle(root);
  for (
    let node: DirectInstance | null | undefined =
      focused === null ? undefined : instanceOfHandle(focused);
    node !== undefined && node !== null;
    node = node.parent
  ) {
    if (node === start) return true;
  }
  return false;
}

/**
 * The focus manager of the nearest `FocusScope`; outside one, it walks the whole application
 * (the `DirectFocusContext` walkers).
 */
export function useFocusManager(): FocusManager {
  const scoped = useContext(FocusManagerContext);
  const app = useContext(DirectFocusContext);
  return useMemo(
    () =>
      scoped ?? {
        focusNext: (options) => app.focusNext(undefined, options),
        focusPrevious: (options) => app.focusPrevious(undefined, options),
        focusFirst: (options) => app.focusFirst(undefined, options),
        focusLast: (options) => app.focusLast(undefined, options),
        getFocused: () => app.getFocused(),
      },
    [scoped, app],
  );
}

/**
 * A focus manager over the subtree of the element `root` holds, for a component that owns its
 * own host element (a toolbar). Each walker returns null until `root` is attached.
 */
export function useFocusManagerRef(root: { readonly current: DirectHandle | null }): FocusManager {
  return useMemo<FocusManager>(() => {
    const within = <Result>(walk: (handle: DirectHandle) => Result | null): Result | null =>
      root.current === null ? null : walk(root.current);
    return {
      focusNext: (options) => within((handle) => focusNext(handle, options)),
      focusPrevious: (options) => within((handle) => focusPrevious(handle, options)),
      focusFirst: (options) => within((handle) => focusFirst(handle, options)),
      focusLast: (options) => within((handle) => focusLast(handle, options)),
      getFocused,
    };
  }, [root]);
}

export interface FocusScopeProps {
  /** Tab and Shift+Tab wrap inside the scope and never leave it. */
  contain?: boolean;
  /** Focus returns to the previously focused element when the scope unmounts. */
  restoreFocus?: boolean;
  /** Focus the first focusable element when the scope mounts. */
  autoFocus?: boolean;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
  ref?: Ref<DirectHandle>;
}

export interface UseFocusScopeProps {
  contain?: boolean | undefined;
  restoreFocus?: boolean | undefined;
  autoFocus?: boolean | undefined;
}

/**
 * `FocusScope` for a component that owns its host element: scopes focus to the subtree of `root`
 * and returns the props to spread on that element. A nested overlay inside `root` keeps its own
 * Tab handling.
 */
export function useFocusScope(
  root: { readonly current: DirectHandle | null },
  options: UseFocusScopeProps,
): { onKeyDownCapture?: (event: DirectKeyEvent) => void } {
  const { contain = false, restoreFocus = false, autoFocus = false } = options;
  // Read during the first render: a child's `autoFocus` runs before this component's layout effect.
  const [restoreTo] = useState(() => (restoreFocus ? getFocused() : null));
  const manager = useFocusManagerRef(root);
  const focusOnMount = useEffectEvent(() => {
    if (autoFocus) manager.focusFirst();
  });
  // Mount only: a later change of the prop does not steal focus.
  useLayoutEffect(() => focusOnMount(), []);
  useLayoutEffect(
    () => () => {
      if (restoreTo !== null) restoreTo.focus();
    },
    [restoreTo],
  );
  const onKeyDownCapture = (event: DirectKeyEvent): void => {
    // The host names keys in lower case; a terminal's Shift+Tab arrives as `previous`.
    const key = event.key.toLowerCase();
    const shift = key === "previous" || event.modifiers.includes("shift");
    if (key !== "tab" && key !== "previous") return;
    if (event.modifiers.some((name) => name !== "shift")) return;
    if (inNestedOverlay(root.current, event.target)) return;
    event.preventDefault();
    const walk = { wrap: true, accept: tabStop };
    if (shift) manager.focusPrevious(walk);
    else manager.focusNext(walk);
  };
  return contain ? { onKeyDownCapture } : {};
}

/** Whether `target` sits inside an overlay that is itself inside `root` (that overlay owns its Tab). */
export function inNestedOverlay(root: DirectHandle | null, target: DirectHandle): boolean {
  const rootInstance = root === null ? undefined : instanceOfHandle(root);
  for (
    let node = instanceOfHandle(target)?.parent ?? null;
    node !== null && node !== rootInstance;
    node = node.parent
  ) {
    if (node.kind === "overlay") return true;
  }
  return false;
}

/**
 * Scopes focus movement to a subtree. It renders one `view` (the walkers need a host element
 * to start from); give it layout through `className`/`style`.
 */
export function FocusScope(props: FocusScopeProps): ReactElement {
  const root = useRef<DirectHandle | null>(null);
  const ref = useMergedRefProp<DirectHandle>(root, props);
  const manager = useFocusManagerRef(root);
  const scopeProps = useFocusScope(root, props);
  return createElement(
    FocusManagerContext.Provider,
    { value: manager },
    createElement(
      "div",
      {
        ref,
        ...(props.className === undefined ? {} : { className: props.className }),
        ...(props.style === undefined ? {} : { style: props.style }),
        ...scopeProps,
      },
      props.children,
    ),
  );
}
