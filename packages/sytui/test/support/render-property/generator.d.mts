import type { ReactElement } from "react";

export interface Tree {
  readonly k: string;
  readonly t: string;
}
export type Step =
  | { readonly op: "tree"; readonly tree: Tree }
  | { readonly op: "resize"; readonly size: [number, number] }
  | { readonly op: "wheel"; readonly at: [number, number]; readonly dy: number }
  | { readonly op: "key"; readonly key: string }
  | { readonly op: "click"; readonly at: [number, number] };

export function sequence(
  seed: number,
  options: { readonly components: boolean; readonly input: boolean; readonly steps: number },
): {
  readonly seed: number;
  readonly size: [number, number];
  /** Starts with the first tree. */
  readonly steps: [Extract<Step, { op: "tree" }>, ...Step[]];
};
export function toReact(node: Tree): ReactElement;
