import type { ReactPrimitiveHandle, ReactPrimitiveType } from "../host-types.ts";
import type { DirectInstance } from "./contract.ts";
import { idKey } from "./props.ts";

/** A rectangle in terminal cells: the top-left corner and the size. */
export interface DirectRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

/** What `ref.current` holds for a direct host element. */
export interface DirectHandle extends ReactPrimitiveHandle {
  /** Asks the host to move native focus to this element. */
  focus(): void;
  /** Releases native focus when this element holds it. */
  blur(): void;
  /**
   * The border box of this element in cells, as of the last accepted commit; null before the first
   * commit that placed it (or while it has no placement, e.g. `hidden`).
   */
  getRect(): DirectRect | null;
}

/** The application an instance belongs to, as the focus tree-walkers see it. */
export interface DirectFocusHost {
  /** The elements at the top of the tree. */
  roots(): readonly DirectInstance[];
  /** The element that holds native focus, if the host has one for it. */
  focused(): DirectInstance | undefined;
}

/** The focus and geometry paths of one instance; the interaction graph binds them when the instance mounts. */
export interface DirectFocusTarget {
  focus(): void;
  blur(): void;
  rect(): DirectRect | null;
  readonly host: DirectFocusHost;
}

const PUBLIC_TYPES: Readonly<Record<string, true>> = {
  "custom-surface": true,
  input: true,
  overlay: true,
  portal: true,
  "scroll-area": true,
  text: true,
  view: true,
};
const focusTargets = new WeakMap<DirectInstance, DirectFocusTarget>();
const handles = new WeakMap<DirectInstance, DirectHandle>();
const instances = new WeakMap<DirectHandle, DirectInstance>();
let latestHost: WeakRef<DirectFocusHost> | undefined;

/** Routes `focus()`/`blur()` of the instance's public handle. Weakly held; dies with the instance. */
export function bindInstanceFocus(instance: DirectInstance, target: DirectFocusTarget): void {
  focusTargets.set(instance, target);
  latestHost = new WeakRef(target.host);
}

/** The host of the most recently mounted element: the application focus walkers act on without a root. */
export function latestFocusHost(): DirectFocusHost | undefined {
  return latestHost?.deref();
}

/** The host a handle's element is mounted in. */
export function focusHostOf(instance: DirectInstance): DirectFocusHost | undefined {
  return focusTargets.get(instance)?.host;
}

/** The instance behind a public handle, or undefined for a handle this module did not make. */
export function instanceOfHandle(handle: DirectHandle): DirectInstance | undefined {
  return instances.get(handle);
}

/** The frozen public handle of an instance, the same object for its whole life. */
export function publicInstanceOf(instance: DirectInstance): DirectHandle {
  const existing = handles.get(instance);
  if (existing !== undefined) return existing;
  const kind =
    instance.type === "#text"
      ? "text"
      : Object.hasOwn(PUBLIC_TYPES, instance.type)
        ? instance.type
        : "view";
  const handle: DirectHandle = Object.freeze({
    kind: kind as ReactPrimitiveType | "text",
    // The id is read when the handle is made; handles are per-instance and ids rarely change.
    id: idKey(instance.props.id),
    focus: (): void => focusTargets.get(instance)?.focus(),
    blur: (): void => focusTargets.get(instance)?.blur(),
    getRect: (): DirectRect | null => focusTargets.get(instance)?.rect() ?? null,
  });
  handles.set(instance, handle);
  instances.set(handle, instance);
  return handle;
}
