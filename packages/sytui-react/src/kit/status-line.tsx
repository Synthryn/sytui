/** @jsxRuntime classic */
/** @jsx React.createElement */
// Classic runtime: the module graph must not link react/jsx-runtime before the
// public entrypoint has checked the installed React version.
import * as React from "react";
import type { ReactElement, ReactNode } from "react";
import { cx } from "@sytui/ui";
import { Row, Text } from "../catalogue.ts";
import { partProps, type KitPartStyles, type KitSurfaceProps } from "./shared.ts";

export type StatusLinePart = "root" | "left" | "right" | "segment" | "separator";

/** Default utilities of a status line's parts; build a status line from your own primitives with them. */
export function statusLineVariants(): Readonly<Record<StatusLinePart, string>> {
  return {
    root: "row items-center gap-1 fg-muted w-full",
    left: "row items-center gap-1 min-w-0 overflow-clip",
    right: "row items-center gap-1 shrink-0",
    segment: "min-w-0 truncate fg-muted",
    separator: "shrink-0 fg-muted",
  };
}

/** A status-line segment that says how much it matters and how far it may give way. */
export interface StatusLineSegment {
  readonly content: ReactNode;
  /** Higher survives longer; segments shrink and drop lowest priority first. Default 0. */
  readonly priority?: number;
  /** Cells the segment keeps while it shrinks; default the text width, at most 4 for text. */
  readonly minWidth?: number;
  /** Whether the segment may truncate with an ellipsis; default true for text, false for nodes. */
  readonly shrink?: boolean;
  /** Cell width of a node `content`, which cannot be measured; text is measured. */
  readonly width?: number;
}

export type StatusLineItem = ReactNode | StatusLineSegment;

interface Planned {
  readonly side: "left" | "right";
  readonly order: number;
  readonly segment: StatusLineSegment;
  readonly natural: number;
  readonly min: number;
  width: number;
}

const GAP = 3; // " • ": the separator plus the gap on both sides

const isSegment = (item: StatusLineItem): item is StatusLineSegment =>
  typeof item === "object" && item !== null && !React.isValidElement(item) && "content" in item;

const isShown = (item: StatusLineItem) => {
  const content = isSegment(item) ? item.content : item;
  return content !== null && content !== undefined && content !== false && content !== "";
};

/** Truncates text to `width` cells; shortcut: counts UTF-16 units, so wide glyphs are not measured. */
function fit(text: string, width: number, ascii: boolean): string {
  if (text.length <= width) return text;
  const mark = ascii ? "." : "…";
  return width <= 1 ? mark.repeat(Math.max(width, 0)) : `${text.slice(0, width - 1)}${mark}`;
}

// Least important first; on a tie the left side and later segments give way first.
const weakest = (a: Planned, b: Planned) =>
  (a.segment.priority ?? 0) - (b.segment.priority ?? 0) ||
  (a.side === b.side ? b.order - a.order : a.side === "left" ? -1 : 1);

/**
 * Chooses a width for each segment so the line fits `columns`: the lowest
 * priority truncates to its minimum first, then drops, lowest priority first.
 * Returns the survivors with their final widths.
 */
function plan(
  left: readonly StatusLineItem[],
  right: readonly StatusLineItem[],
  columns: number,
): Planned[] {
  const items: Planned[] = [
    ...left.map((item, order) => ["left", order, item] as const),
    ...right.map((item, order) => ["right", order, item] as const),
  ].map(([side, order, item]) => {
    const segment = isSegment(item) ? item : { content: item };
    const text =
      typeof segment.content === "string" || typeof segment.content === "number"
        ? String(segment.content)
        : undefined;
    const natural = segment.width ?? text?.length ?? segment.minWidth ?? 1;
    const shrinks = segment.shrink ?? text !== undefined;
    const min = shrinks ? Math.min(natural, segment.minWidth ?? 4) : natural;
    return { side, order, segment, natural, min, width: natural };
  });
  const total = (list: readonly Planned[]) => {
    const sideWidth = (side: Planned["side"]) => {
      const own = list.filter((entry) => entry.side === side);
      return own.reduce((sum, entry) => sum + entry.width, 0) + GAP * Math.max(own.length - 1, 0);
    };
    const leftWidth = sideWidth("left");
    const rightWidth = sideWidth("right");
    return leftWidth + rightWidth + (leftWidth > 0 && rightWidth > 0 ? GAP : 0);
  };
  let kept = items;
  for (const entry of items.toSorted(weakest)) {
    const excess = total(kept) - columns;
    if (excess <= 0) break;
    entry.width -= Math.min(excess, entry.width - entry.min);
  }
  while (kept.length > 1 && total(kept) > columns) {
    const [drop] = kept.toSorted(weakest);
    kept = kept.filter((entry) => entry !== drop);
  }
  return kept;
}

export interface StatusLineProps extends KitSurfaceProps {
  /**
   * Left segments, in order; strings become muted text, nodes (buttons) are used as given, and a
   * {@link StatusLineSegment} adds a priority, minimum width or shrink rule.
   */
  readonly left?: readonly StatusLineItem[];
  /** Right segments; these keep their width while the left side truncates. */
  readonly right?: readonly StatusLineItem[];
  /**
   * The line's width in cells. With it, segments shrink with an ellipsis and drop by priority
   * (lowest first) so the important ones survive; without it only the left side truncates.
   */
  readonly columns?: number;
  /** Drawn between neighbouring segments; default `•`, or `-` when `ascii`. */
  readonly separator?: string;
  readonly ascii?: boolean;
  readonly partStyles?: KitPartStyles<StatusLinePart>;
}

/** A muted one-row status line: segments split by a separator, the left truncating first. */
export function StatusLine({
  left = [],
  right = [],
  separator,
  ascii = false,
  columns,
  partStyles,
  id,
  className,
  style,
}: StatusLineProps): ReactElement {
  const variants = statusLineVariants();
  const root = partProps(partStyles, "root", cx(variants.root, className), style);
  const mark = separator ?? (ascii ? "-" : "•");
  const shownLeft = left.filter(isShown);
  const shownRight = right.filter(isShown);
  const survivors =
    columns === undefined ? undefined : plan(shownLeft, shownRight, Math.max(columns, 0));
  const group = (items: readonly StatusLineItem[], part: "left" | "right") => {
    const shown = items.flatMap((item, order) => {
      const planned = survivors?.find((entry) => entry.side === part && entry.order === order);
      if (survivors !== undefined && planned === undefined) return [];
      const segment = isSegment(item) ? item : { content: item };
      const content =
        planned !== undefined &&
        planned.width < planned.natural &&
        (typeof segment.content === "string" || typeof segment.content === "number")
          ? fit(String(segment.content), planned.width, ascii)
          : segment.content;
      return [{ content, keep: segment.shrink === false }];
    });
    return (
      <Row {...partProps(partStyles, part, variants[part])}>
        {shown.flatMap(({ content: segment, keep }, index) => [
          ...(index === 0
            ? []
            : [
                <Text
                  key={`sep:${String(index)}`}
                  text={mark}
                  {...partProps(partStyles, "separator", variants.separator)}
                />,
              ]),
          typeof segment === "string" || typeof segment === "number" ? (
            <Text
              key={`seg:${String(index)}`}
              text={String(segment)}
              {...partProps(partStyles, "segment", keep ? "shrink-0 fg-muted" : variants.segment)}
            />
          ) : (
            <Row key={`seg:${String(index)}`} className="row min-w-0">
              {segment}
            </Row>
          ),
        ])}
      </Row>
    );
  };
  return (
    <Row id={id} label="status" className={root.className} style={root.style}>
      {group(shownLeft, "left")}
      <Row className="row grow min-w-0">
        <Text text=" " />
      </Row>
      {group(shownRight, "right")}
    </Row>
  );
}
