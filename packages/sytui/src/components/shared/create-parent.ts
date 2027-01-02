import {
  createElement,
  type Attributes,
  type FunctionComponent,
  type ReactElement,
  type ReactNode,
} from "react";

/** So many children are given as arguments; many times more would overflow the stack. */
const MOST_ARGUMENTS = 1_000;

/** `createElement` for a list of children that can have any length. */
export function createParent<Props extends object>(
  type: string | FunctionComponent<Props>,
  props: (Attributes & Props) | null,
  children: readonly ReactNode[],
): ReactElement {
  return children.length <= MOST_ARGUMENTS
    ? createElement(type, props, ...children)
    : createElement(type, Object.assign({}, props, { children }));
}
