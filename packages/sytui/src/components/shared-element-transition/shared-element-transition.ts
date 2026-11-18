import { createContext, createElement, useRef, type ReactElement, type ReactNode } from "react";
import type { DirectRect } from "../../react/index.ts";

/** Where the `SharedElement`s of one transition scope were when they left, by name. */
export interface SharedElementStore {
  readonly departed: Map<string, DirectRect>;
  /** Where each mounted element is, by name: a newcomer reads it while rendering, so it is first committed hidden. */
  readonly placed: Map<string, DirectRect>;
}

/** The scope `SharedElement`s read; `null` outside a `SharedElementTransition`. */
export const SharedElementContext = createContext<SharedElementStore | null>(null);

export interface SharedElementTransitionProps {
  children?: ReactNode;
}

/**
 * Scopes a set of `SharedElement`s: when an element named `name` leaves and another with the same
 * name arrives in the same commit, the arrival glides from where the other was. It renders no
 * element of its own.
 */
export function SharedElementTransition(props: SharedElementTransitionProps): ReactElement {
  const store = useRef<SharedElementStore | null>(null);
  store.current ??= { departed: new Map(), placed: new Map() };
  return createElement(SharedElementContext.Provider, { value: store.current }, props.children);
}
