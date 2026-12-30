// The words linear mode says of the nodes of a frame.
import type { SytuiFrameAccessibility } from "./facade-types.ts";

export type FrameNode = SytuiFrameAccessibility["accessibility"]["nodes"][number];
type LiveUpdate = SytuiFrameAccessibility["accessibility"]["liveUpdates"][number];

/** Roles whose value is what the control shows; a text field's is echoed instead. */
const VALUED: ReadonlySet<FrameNode["role"]> = new Set(["separator", "slider", "spinbutton"]);

/** The value said with a focused control; a field with an echo already shows its own. */
export function spokenValue(node: FrameNode, echoed: boolean): string {
  return !echoed && VALUED.has(node.role) ? (node.value ?? "") : "";
}

/** What a screen reader says of a control's state. */
function states({ state }: FrameNode): string[] {
  const { current } = state;
  return [
    state.disabled ? "disabled" : "",
    state.pressed === true ? "pressed" : state.pressed === "mixed" ? "partly pressed" : "",
    state.checked === true ? "checked" : state.checked === "mixed" ? "mixed" : "",
    state.selected ? "selected" : "",
    state.expanded === true ? "expanded" : "",
    current === undefined ? "" : current === true ? "current" : `current ${current}`,
    state.readOnly === true ? "read-only" : "",
    state.required === true ? "required" : "",
    state.invalid === true ? "invalid" : "",
    state.level === undefined ? "" : `level ${state.level}`,
  ];
}

/** `2 of 7`, where an item stands in its list or in its branch of a tree. */
function place({ state: { posInSet, setSize } }: FrameNode): string {
  return posInSet === undefined || setSize === undefined ? "" : `${posInSet} of ${setSize}`;
}

function sentence(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(", ");
}

/** `name, role[, state]`; the value and the place are added by who says them. */
export function describeNode(node: FrameNode): string {
  return sentence([node.name, node.role, ...states(node)]);
}

/** A radio takes `required` and `invalid`, and the words of its error, from its group. */
export function validated(node: FrameNode, nodes: readonly FrameNode[]): FrameNode {
  if (node.role !== "radio") return node;
  let group = nodes.find((candidate) => candidate.id === node.parentId);
  while (group !== undefined && group.role !== "radiogroup") {
    const { parentId } = group;
    group = nodes.find((candidate) => candidate.id === parentId);
  }
  if (group === undefined) return node;
  const { required, invalid } = group.state;
  return {
    ...node,
    description: node.description ?? group.description,
    state: {
      ...node.state,
      ...(required === true ? { required } : {}),
      ...(invalid === true ? { invalid } : {}),
    },
  };
}

/** A focused control: `name, role, value, states, place`. */
export function focusLine(node: FrameNode, value: string): string {
  return sentence([node.name, node.role, value, ...states(node), place(node)]);
}

/** A highlighted row, `name, states`, without the place, which can change while the row stays. */
export function rowWords(node: FrameNode): string {
  return sentence([node.name, ...states(node)]);
}

/** A highlighted row as it is said. */
export function rowLine(node: FrameNode): string {
  return sentence([rowWords(node), place(node)]);
}

/** The words of an invalid control's error, without what a live region says in the same frame. */
export function errorWords(node: FrameNode, liveUpdates: readonly LiveUpdate[]): string {
  return liveUpdates.reduce(
    (words, update) => words.replace(update.text, ""),
    node.description ?? "",
  );
}
