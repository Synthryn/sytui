import type { Condition } from "./contract.ts";

export interface Declared {
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
}

export type Direction = "ltr" | "rtl";

/**
 * The physical form of a declaration that follows the reading direction, in each direction. Rows are
 * not mirrored here: the components that are rows mirror themselves.
 */
export function physical(declared: Declared): Record<Direction, Declared> | undefined {
  const { property, value } = declared;
  const edge = /inline-(start|end)/u.exec(property)?.[1];
  const aligned =
    property === "text-align" && (value === "start" || value === "end") ? value : null;
  const side = edge ?? aligned;
  if (side === null) return undefined;
  const to = (direction: Direction): Declared => {
    const physicalSide = (side === "start") === (direction === "ltr") ? "left" : "right";
    if (aligned !== null) return { ...declared, value: physicalSide };
    // `inset-inline-start` is plain `left`; margins, padding and borders keep their prefix.
    const logical = property.startsWith("inset-") ? `inset-inline-${side}` : `inline-${side}`;
    return { ...declared, property: property.replace(logical, physicalSide) };
  };
  return { ltr: to("ltr"), rtl: to("rtl") };
}

export function inDirection(value: Direction): Condition {
  return { kind: "attr", namespace: "html", name: "dir", op: "equal", value };
}
