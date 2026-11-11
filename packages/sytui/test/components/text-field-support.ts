import { latestFocusHost, type DirectInstance } from "../../src/react/index.ts";

/** Every mounted host element of `kind`, in tree order. */
export function hostElements(kind: string): DirectInstance[] {
  const found: DirectInstance[] = [];
  const visit = (instance: DirectInstance): void => {
    if (instance.kind === kind) found.push(instance);
    for (const child of instance.children) visit(child);
  };
  for (const root of latestFocusHost()?.roots() ?? []) visit(root);
  return found;
}

/** The props of the nth host `input`. */
export function inputProps(index = 0): Readonly<Record<string, unknown>> {
  const input = hostElements("input")[index];
  if (input === undefined) throw new Error("no host input is mounted");
  return input.props;
}
