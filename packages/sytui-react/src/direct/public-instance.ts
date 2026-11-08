import type { ReactPrimitiveHandle, ReactPrimitiveType } from "../host-types.ts";
import type { DirectInstance } from "./contract.ts";
import { idKey } from "./props.ts";

/** What `ref.current` holds for a direct host element. */
export interface DirectHandle extends ReactPrimitiveHandle {
  /** Asks the host to move native focus to this element. */
  focus(): void;
  /** Releases native focus when this element holds it. */
  blur(): void;
}

/** The focus path of one instance; the interaction graph binds it when the instance mounts. */
export interface DirectFocusTarget {
  focus(): void;
  blur(): void;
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

/** Routes `focus()`/`blur()` of the instance's public handle. Weakly held; dies with the instance. */
export function bindInstanceFocus(instance: DirectInstance, target: DirectFocusTarget): void {
  focusTargets.set(instance, target);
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
  });
  handles.set(instance, handle);
  return handle;
}
