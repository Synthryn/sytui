import { createContext } from "react";
import {
  focusHostOf,
  instanceOfHandle,
  latestFocusHost,
  publicInstanceOf,
  type DirectFocusHost,
  type DirectHandle,
  type DirectInstance,
} from "./react/index.ts";
import { focusAtMount } from "./react/direct/public-instance.ts";
import { isFocusable, isTabStop } from "./direct-interaction-props.ts";
import { inPaintOrder, modalScopeId } from "./direct-overlay-order.ts";

export interface DirectFocusMoveOptions {
  /** Continue from the other end when the walk runs off the tree; default false. */
  readonly wrap?: boolean;
  /** Only elements this accepts can take focus; default every focusable element. */
  readonly accept?: (handle: DirectHandle) => boolean;
}

/** An element to walk in, or a whole app. Left out it is the app that mounted an element last, which is right only where one app runs. */
type FocusRoot = DirectHandle | DirectFocusHost;

/**
 * A focus tree-walker over `root`, in tree order. It returns the element it focused, or null when
 * nothing accepted it (focus does not move). Elements inside a bridge subtree are not walked.
 */
type FocusWalker = (root?: FocusRoot, options?: DirectFocusMoveOptions) => DirectHandle | null;

/** The app a component is rendered in: several can run in one process. */
export const FocusHostContext = createContext<DirectFocusHost | undefined>(undefined);

function collect(
  instance: DirectInstance,
  skipModals: boolean,
  out: DirectInstance[],
  modals: DirectInstance[],
): void {
  if (instance.hidden) return;
  if (instance.kind === "overlay" && instance.props.layer === "modal") {
    modals.push(instance);
    if (skipModals) return;
  }
  if (instance.kind !== "scope" && isFocusable(instance)) out.push(instance);
  for (const child of instance.children) collect(child, skipModals, out, modals);
}

function focusables(roots: readonly DirectInstance[], skipModals: boolean): DirectInstance[] {
  const out: DirectInstance[] = [];
  const modals: DirectInstance[] = [];
  for (const root of roots) collect(root, skipModals, out, modals);
  return out;
}

/** The modal overlay painted on top; undefined when none is open. */
export function topModal(host: DirectFocusHost): DirectInstance | undefined {
  return openModals(host).at(-1);
}

/** Not hidden, and inside the open modal when one is open: where native focus can land. */
export function reachable(instance: DirectInstance, modal: DirectInstance | undefined): boolean {
  let inModal = modal === undefined;
  for (
    let at: DirectInstance | undefined = instance;
    at !== undefined;
    at = at.parent ?? undefined
  ) {
    if (at.hidden) return false;
    if (at === modal) inModal = true;
  }
  return inModal;
}

/** The open modal overlays in paint order; the snapshot opens their scopes in this order too. */
function openModals(host: DirectFocusHost): readonly DirectInstance[] {
  const modals: DirectInstance[] = [];
  for (const root of host.roots()) collect(root, false, [], modals);
  return inPaintOrder(modals);
}

/** The id of the top modal's focus scope in the live tree (the snapshot's naming), null when none is open. */
export function topModalScopeId(host: DirectFocusHost): string | null {
  const modals = openModals(host);
  const top = modals.at(-1);
  if (top === undefined) return null;
  return modalScopeId(top, modals.length === 1);
}

/** Native focus scoping: while a modal overlay is open, only its subtree takes focus. */
function activeScope(host: DirectFocusHost): { roots: readonly DirectInstance[]; skip: boolean } {
  const top = topModal(host);
  return top === undefined ? { roots: host.roots(), skip: true } : { roots: [top], skip: false };
}

function walk(
  host: DirectFocusHost,
  root: DirectInstance | null,
  forward: boolean,
  from: "focused" | "end",
  options: DirectFocusMoveOptions,
): DirectInstance | null {
  const scope = root === null ? activeScope(host) : { roots: [root], skip: false };
  return step(host, focusables(scope.roots, scope.skip), forward, from, options);
}

/** The element a move from the focused one (or from an end) lands on among `all`, in tree order. */
function step(
  host: DirectFocusHost,
  all: readonly DirectInstance[],
  forward: boolean,
  from: "focused" | "end",
  options: DirectFocusMoveOptions,
): DirectInstance | null {
  const { accept, wrap = false } = options;
  const take = (instance: DirectInstance): boolean =>
    accept === undefined || accept(publicInstanceOf(instance));
  const current = host.focused();
  const at = from === "end" || current === undefined ? -1 : all.indexOf(current);
  // Position -1 starts a forward walk before the first element and a backward walk after the last.
  const start = at < 0 ? (forward ? -1 : all.length) : at;
  const direction = forward ? 1 : -1;
  for (let count = 1; count <= all.length; count += 1) {
    let index = start + direction * count;
    const outside = index < 0 || index >= all.length;
    if (outside && !wrap) return null;
    index = ((index % all.length) + all.length) % all.length;
    const candidate = all[index];
    if (candidate !== undefined && hasArea(candidate) && take(candidate)) return candidate;
  }
  return null;
}

/** The host refuses focus on a node without area, so a walk must step over it. */
export function hasArea(instance: DirectInstance): boolean {
  const rect = publicInstanceOf(instance).getRect();
  return rect === null || (rect.width > 0 && rect.height > 0);
}

const isHost = (root: FocusRoot): root is DirectFocusHost => "roots" in root;

function hostFor(root: FocusRoot | undefined): {
  host: DirectFocusHost;
  instance: DirectInstance | null;
} | null {
  if (root === undefined) {
    const host = latestFocusHost();
    return host === undefined ? null : { host, instance: null };
  }
  if (isHost(root)) return { host: root, instance: null };
  const instance = instanceOfHandle(root);
  const host = instance === undefined ? undefined : focusHostOf(instance);
  if (instance === undefined || host === undefined) {
    throw new TypeError("the focus root is not a mounted direct element");
  }
  return { host, instance };
}

function find(
  root: FocusRoot | undefined,
  forward: boolean,
  from: "focused" | "end",
  options: DirectFocusMoveOptions = {},
): { readonly handle: DirectHandle; readonly isFocused: boolean } | null {
  const where = hostFor(root);
  if (where === null) return null;
  const found = walk(where.host, where.instance, forward, from, options);
  if (found === null) return null;
  return { handle: publicInstanceOf(found), isFocused: where.host.focused() === found };
}

function move(...args: Parameters<typeof find>): DirectHandle | null {
  const found = find(...args);
  if (found?.isFocused === false) found.handle.focus();
  return found?.handle ?? null;
}

/** `focusFirst` for `autoFocus`, as the element of `root` mounts: it takes no reader of a feed along. */
export function focusFirstAtMount(
  root: { readonly current: DirectHandle | null },
  options?: DirectFocusMoveOptions,
): void {
  if (root.current === null) return;
  const found = find(root.current, true, "end", options);
  if (found?.isFocused === false) focusAtMount(found.handle);
}

export const focusNext: FocusWalker = (root, options) => move(root, true, "focused", options);
export const focusPrevious: FocusWalker = (root, options) => move(root, false, "focused", options);
export const focusFirst: FocusWalker = (root, options) => move(root, true, "end", options);
export const focusLast: FocusWalker = (root, options) => move(root, false, "end", options);

/** The element with the focus in the app `root` is or belongs to; null for a root that is gone. */
export function getFocused(root?: FocusRoot | null): DirectHandle | null {
  const focused = focusHost(root)?.focused();
  return focused === undefined ? null : publicInstanceOf(focused);
}

function focusHost(root: FocusRoot | null | undefined): DirectFocusHost | undefined {
  if (root === undefined) return latestFocusHost();
  if (root === null) return undefined;
  if (isHost(root)) return root;
  const instance = instanceOfHandle(root);
  return instance === undefined ? undefined : focusHostOf(instance);
}

/**
 * Tab and Shift+Tab when some focusable element is kept out of the tab order. Native focus moves
 * through every focusable element; this walks the tab stops only. False means native routing
 * should handle the key (nothing is excluded, or the focus sits in a bridge subtree).
 */
export function tabStep(host: DirectFocusHost, forward: boolean): boolean {
  const current = host.focused();
  if (current === undefined) return false;
  const scope = activeScope(host);
  const all = focusables(scope.roots, scope.skip);
  if (all.every(isTabStop)) return false;
  const found = step(host, all, forward, "focused", {
    wrap: true,
    accept: (handle) => {
      const instance = instanceOfHandle(handle);
      return instance !== undefined && isTabStop(instance);
    },
  });
  if (found === null) return false;
  if (found !== current) publicInstanceOf(found).focus();
  return true;
}
