import { latestFocusHost, type DirectInstance } from "../../src/react/index.ts";
import type { Mounted } from "./support.ts";

/** Every mounted host element under the roots, depth first. */
export function mountedInstances(): DirectInstance[] {
  const out: DirectInstance[] = [];
  const visit = (instance: DirectInstance): void => {
    out.push(instance);
    for (const child of instance.children) visit(child);
  };
  for (const root of latestFocusHost()?.roots() ?? []) visit(root);
  return out;
}

/** The first mounted element with a prop `name`, or a thrown error naming it. */
export function withProp(name: string): DirectInstance {
  const found = mountedInstances().find((instance) => name in instance.props);
  if (found === undefined) throw new Error(`no mounted element has prop ${name}`);
  return found;
}

/** An 8x4 PNG, left half red and right half blue. */
export const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAFElEQVR4nGP4z8AAR0jM/wzUkwAAOn4f4QhCQp4AAAAASUVORK5CYII=";

/** The `aria-valuetext` a screen reader hears from the named node. */
export function spokenValue(view: Mounted, role: string, name: string): string | null | undefined {
  return view.accessibility().nodes.find((node) => node.role === role && node.name === name)?.value;
}

/** A retained binary prop, or a thrown error when it is not a `Uint8Array`. */
export function bytesProp(instance: DirectInstance, name: string): Uint8Array {
  const value = instance.props[name];
  if (!(value instanceof Uint8Array)) throw new Error(`prop ${name} is not a Uint8Array`);
  return value;
}
