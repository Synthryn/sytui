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

export interface StatusLineProps extends KitSurfaceProps {
  /** Left segments, in order; strings become muted text, nodes (buttons) are used as given. */
  readonly left?: readonly ReactNode[];
  /** Right segments; these keep their width while the left side truncates. */
  readonly right?: readonly ReactNode[];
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
  partStyles,
  id,
  className,
  style,
}: StatusLineProps): ReactElement {
  const variants = statusLineVariants();
  const root = partProps(partStyles, "root", cx(variants.root, className), style);
  const mark = separator ?? (ascii ? "-" : "•");
  const group = (segments: readonly ReactNode[], part: "left" | "right") => {
    const shown = segments.filter(
      (segment) => segment !== null && segment !== undefined && segment !== false && segment !== "",
    );
    return (
      <Row {...partProps(partStyles, part, variants[part])}>
        {shown.flatMap((segment, index) => [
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
              {...partProps(partStyles, "segment", variants.segment)}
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
      {group(left, "left")}
      <Row className="row grow min-w-0">
        <Text text=" " />
      </Row>
      {group(right, "right")}
    </Row>
  );
}
