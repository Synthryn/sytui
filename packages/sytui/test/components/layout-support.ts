import { latestFocusHost, publicInstanceOf, type DirectInstance } from "../../src/react/index.ts";

export interface Box {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

function collect(instance: DirectInstance, role: string, into: DirectInstance[]): void {
  if (instance.props.role === role) into.push(instance);
  for (const child of instance.children) collect(child, role, into);
}

/** The border box (terminal cells) of every mounted element with `role`, in tree order. */
export function boxes(role: string): Box[] {
  const found: DirectInstance[] = [];
  for (const root of latestFocusHost()?.roots() ?? []) collect(root, role, found);
  return found.map((instance) => {
    const rect = publicInstanceOf(instance).getRect();
    if (rect === null) throw new Error(`${role} has no placement`);
    return rect;
  });
}

/** The border box of the first mounted element with `role`. */
export function boxOf(role: string): Box {
  const [first] = boxes(role);
  if (first === undefined) throw new Error(`no ${role} mounted`);
  return first;
}

/** The column and width of the inside of the first `containerRole` (inside `border` cells of border), and those of every `itemRole`. */
export function insideAndItems(
  containerRole: string,
  itemRole: string,
  border = 0,
): { inside: [number, number]; items: [number, number][] } {
  const container = boxOf(containerRole);
  return {
    inside: [container.column + border, container.width - 2 * border],
    items: boxes(itemRole).map((item) => [item.column, item.width]),
  };
}
