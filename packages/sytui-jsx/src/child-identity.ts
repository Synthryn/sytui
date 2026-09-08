import type { UIElement } from "./types.ts";

export function childIdentityFor(parentIdentity: string, child: UIElement, index: number): string {
  return `${parentIdentity}/${child.key === null ? `index:${index}` : `key:${encodeURIComponent(child.key)}`}`;
}
