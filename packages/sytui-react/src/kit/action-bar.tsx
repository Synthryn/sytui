/** @jsxRuntime classic */
/** @jsx React.createElement */
// Classic runtime: the module graph must not link react/jsx-runtime before the
// public entrypoint has checked the installed React version.
import * as React from "react";
import type { ReactElement, ReactNode } from "react";
import { cx } from "@sytui/ui";
import { Button, Column, Row, Text } from "../catalogue.ts";
import { Divider } from "../catalogue-viewport.ts";
import { partProps, type KitPartStyles, type KitSurfaceProps } from "./shared.ts";

export type ActionBarVariant = "ghost" | "secondary" | "primary";
export type ActionBarPart = "root" | "rule" | "bar" | "start" | "end" | "action";

/** Default utilities of an action bar's parts; build a bar from your own primitives with them. */
export function actionBarVariants(): Readonly<Record<ActionBarPart, string>> {
  return {
    root: "col w-full",
    rule: "fg-muted",
    bar: "row items-center gap-1 px-1",
    start: "row grow min-w-0 items-center gap-1",
    end: "row shrink-0 items-center gap-1",
    action: "",
  };
}

export interface ActionBarAction {
  readonly id: string;
  readonly label: string;
  /** `primary` is the one filled action; `ghost` is the quietest. Default `secondary`. */
  readonly variant?: ActionBarVariant;
  readonly commandId: string;
  readonly disabled?: boolean;
}

export interface ActionBarProps extends KitSurfaceProps {
  /** Left slot: a select, a hint or any status text. */
  readonly start?: ReactNode;
  /** Right slot content placed before `actions`. */
  readonly end?: ReactNode;
  /** Right-aligned buttons in order; put the primary action last. */
  readonly actions?: readonly ActionBarAction[];
  /** Width of the top rule; defaults to the viewport width. */
  readonly columns?: number;
  readonly partStyles?: KitPartStyles<ActionBarPart>;
}

/** A footer bar under a top rule: content on the left, actions on the right. */
export function ActionBar({
  start,
  end,
  actions = [],
  columns,
  partStyles,
  id,
  className,
  style,
}: ActionBarProps): ReactElement {
  const variants = actionBarVariants();
  const root = partProps(partStyles, "root", cx(variants.root, className), style);
  return (
    <Column id={id} label="actions" className={root.className} style={root.style}>
      <Divider
        columns={columns}
        label="actions"
        {...partProps(partStyles, "rule", variants.rule)}
      />
      <Row {...partProps(partStyles, "bar", variants.bar)}>
        <Row {...partProps(partStyles, "start", variants.start)}>{start}</Row>
        <Row {...partProps(partStyles, "end", variants.end)}>
          {end}
          {actions.map((action) => (
            <Button
              key={action.id}
              label={action.label}
              variant={action.variant ?? "secondary"}
              commandId={action.commandId}
              disabled={action.disabled}
              {...partProps(partStyles, "action", variants.action)}
            >
              <Text text={action.label} />
            </Button>
          ))}
        </Row>
      </Row>
    </Column>
  );
}
