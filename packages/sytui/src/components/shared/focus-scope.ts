import * as React from "react";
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
} from "react";
import { instanceOfHandle, type DirectHandle, type DirectInstance } from "../../react/index.ts";
import {
  FocusHostContext,
  focusFirst,
  focusFirstAtMount,
  focusLast,
  focusNext,
  focusPrevious,
  getFocused,
  type DirectFocusMoveOptions,
} from "../../direct-focus.ts";
import { isTabStop } from "../../direct-interaction-props.ts";
import { focusReveals } from "../../direct-event-records.ts";
import type { DirectKeyEvent } from "../../direct-event-types.ts";
import { forwardedAttributes } from "./props-render.ts";
import { isWithin } from "./list-collection.ts";
import { useMergedRefProp } from "./utils.ts";

export type FocusManagerOptions = DirectFocusMoveOptions;

export interface FocusManager {
  focusNext(options?: FocusManagerOptions): DirectHandle | null;
  focusPrevious(options?: FocusManagerOptions): DirectHandle | null;
  focusFirst(options?: FocusManagerOptions): DirectHandle | null;
  focusLast(options?: FocusManagerOptions): DirectHandle | null;
  /** Read it before a sheet opens to give focus back on close: `getFocused()?.focus({ preventScroll: true })`. */
  getFocused(): DirectHandle | null;
}

const FocusManagerContext = createContext<FocusManager | null>(null);

export function tabStop(handle: DirectHandle): boolean {
  const instance = instanceOfHandle(handle);
  return instance !== undefined && isTabStop(instance);
}

export function hasTabStop(root: DirectHandle | null): boolean {
  const start = root === null ? undefined : instanceOfHandle(root);
  const visit = (node: DirectInstance): boolean =>
    node.hidden
      ? false
      : (node !== start && node.kind !== "scope" && isTabStop(node)) || node.children.some(visit);
  return start !== undefined && visit(start);
}

/** The nearest `FocusScope`'s manager, else one over the whole application. */
export function useFocusManager(): FocusManager {
  const scoped = useContext(FocusManagerContext);
  const app = useContext(FocusHostContext);
  return useMemo(
    () =>
      scoped ?? {
        focusNext: (options) => focusNext(app, options),
        focusPrevious: (options) => focusPrevious(app, options),
        focusFirst: (options) => focusFirst(app, options),
        focusLast: (options) => focusLast(app, options),
        getFocused: () => getFocused(app),
      },
    [scoped, app],
  );
}

/** A manager over the subtree of `root`; every walker returns null until it is attached. */
export function useFocusManagerRef(root: { readonly current: DirectHandle | null }): FocusManager {
  const app = useContext(FocusHostContext);
  return useMemo<FocusManager>(() => {
    const within = <Result>(walk: (handle: DirectHandle) => Result | null): Result | null =>
      root.current === null ? null : walk(root.current);
    return {
      focusNext: (options) => within((handle) => focusNext(handle, options)),
      focusPrevious: (options) => within((handle) => focusPrevious(handle, options)),
      focusFirst: (options) => within((handle) => focusFirst(handle, options)),
      focusLast: (options) => within((handle) => focusLast(handle, options)),
      getFocused: () => getFocused(app),
    };
  }, [root, app]);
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

/** `FocusScope` for a component that owns its host element; spread the result on it. */
export function useFocusScope(
  root: { readonly current: DirectHandle | null },
  options: UseFocusScopeProps,
): { onKeyDownCapture?: (event: DirectKeyEvent) => void } {
  const { contain = false, restoreFocus = false, autoFocus = false } = options;
  // Read during the first render: a child's `autoFocus` runs before this component's layout effect.
  const app = useContext(FocusHostContext);
  const [restoreTo] = useState(() => (restoreFocus ? getFocused(app) : null));
  const manager = useFocusManagerRef(root);
  const focusOnMount = React.useEffectEvent(() => {
    if (autoFocus) focusFirstAtMount(root);
  });
  // Mount only: a later change of the prop does not steal focus.
  useLayoutEffect(() => focusOnMount(), []);
  useLayoutEffect(
    () => () => {
      if (restoreTo === null) return;
      // A non-modal scope lets focus leave: a press that took it elsewhere keeps it.
      const focused = getFocused(app);
      if (!contain && focused !== null && !isWithin(focused, root.current)) return;
      // Whoever scrolled or followed a feed meanwhile stays there, as when a browser closes a `<dialog>`.
      restoreTo.focus({ preventScroll: true });
    },
    [restoreTo, contain, root, app],
  );
  const onKeyDownCapture = (event: DirectKeyEvent): void => {
    const shift = event.modifiers.includes("shift");
    if (event.key.toLowerCase() !== "tab") return;
    if (event.modifiers.some((name) => name !== "shift")) return;
    if (focusReveals.has(event)) return;
    if (inNestedOverlay(root.current, event.target)) return;
    if (inNestedContain(root.current, event.target)) return;
    event.preventDefault();
    const walk = { wrap: true, accept: tabStop };
    if (shift) manager.focusPrevious(walk);
    else manager.focusNext(walk);
  };
  useLayoutEffect(() => {
    const instance = root.current === null ? undefined : instanceOfHandle(root.current);
    if (!contain || instance === undefined) return undefined;
    CONTAINING.add(instance);
    return () => {
      CONTAINING.delete(instance);
    };
  }, [contain, root]);
  return contain ? { onKeyDownCapture } : {};
}

/** The roots of the mounted containing scopes. */
const CONTAINING = new Set<object>();

/** Whether `target` sits inside a containing scope nested in `root` (the innermost scope owns Tab). */
function inNestedContain(root: DirectHandle | null, target: DirectHandle): boolean {
  const outer = root === null ? undefined : instanceOfHandle(root);
  for (let at = instanceOfHandle(target) ?? null; at !== null && at !== outer; at = at.parent)
    if (CONTAINING.has(at)) return true;
  return false;
}

/** Whether `target` sits inside an overlay that is itself inside `root` (that overlay owns its Tab). */
export function inNestedOverlay(root: DirectHandle | null, target: DirectHandle): boolean {
  const rootInstance = root === null ? undefined : instanceOfHandle(root);
  for (
    let node = instanceOfHandle(target) ?? null;
    node !== null && node !== rootInstance;
    node = node.parent
  ) {
    if (node.kind === "overlay") return true;
  }
  return false;
}

/** Renders one host element for the walkers to start from; lay it out with `className`/`style`. */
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
        ...forwardedAttributes(props),
        ref,
        ...(props.className === undefined ? {} : { className: props.className }),
        ...(props.style === undefined ? {} : { style: props.style }),
        ...scopeProps,
      },
      props.children,
    ),
  );
}
