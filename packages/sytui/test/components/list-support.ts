import { createElement as h, type ReactElement } from "react";
import { instanceOfHandle, latestFocusHost, type DirectInstance } from "../../src/react/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { mount, type Mounted } from "./support.ts";

function textOf(instance: DirectInstance): string {
  return (instance.text ?? "") + instance.children.map(textOf).join("");
}

/** The text of the element holding native focus ("" when nothing does). */
export function focusedText(): string {
  const focused = getFocused();
  const instance = focused === null ? undefined : instanceOfHandle(focused);
  return instance === undefined ? "" : textOf(instance);
}

/** Presses `keys` and returns the text of the focused element. */
export async function focusAfter(view: Mounted, keys: string): Promise<string> {
  await view.user.keyboard(keys);
  return focusedText();
}

/** Plain `focusable` elements around a collection, to check where Tab goes. */
export function between(collection: ReactElement): ReactElement {
  return h(
    "view",
    { className: "flex-col" },
    h("view", { id: "lead", focusable: true }, h("text", null, "lead")),
    collection,
    h("view", { id: "after", focusable: true }, h("text", null, "after")),
  );
}

/** Mounts `list` after a focusable `lead` (the host focuses the first focusable element on mount). */
export function mountList(
  list: ReactElement,
  options?: Parameters<typeof mount>[1],
): Promise<Mounted> {
  return mount(between(list), options);
}

export const FRUIT = ["Apple", "Banana", "Cherry", "Date", "Elderberry"] as const;

export const names = (view: Mounted, role: string): string[] =>
  view
    .accessibility()
    .nodes.filter((node) => node.role === role)
    .map((node) => node.name ?? "");

export const selectedNames = (view: Mounted, role: string): string[] =>
  view
    .accessibility()
    .nodes.filter((node) => node.role === role && node.state?.selected)
    .map((node) => node.name ?? "");

/** The first element under `instance` whose `role` prop is `role`. */
function findRole(instance: DirectInstance, role: string): DirectInstance | undefined {
  if (instance.props.role === role) return instance;
  return instance.children
    .map((child) => findRole(child, role))
    .find((found) => found !== undefined);
}

function mounted(role: string): DirectInstance {
  const found = (latestFocusHost()?.roots() ?? [])
    .map((root) => findRole(root, role))
    .find((instance) => instance !== undefined);
  if (found === undefined) throw new Error(`no ${role} mounted`);
  return found;
}

/** The committed props of the first mounted element with `role`. */
export function rootProps(role: string): Readonly<Record<string, unknown>> {
  return mounted(role).props;
}

/** The `data-*` attributes of the direct children of the `role` element whose text is `text`. */
export function dataAttributesOf(role: string, text: string): string[] {
  return mounted(role)
    .children.filter((child) => textOf(child) === text)
    .flatMap((child) => Object.keys(child.props).filter((key) => key.startsWith("data-")));
}
