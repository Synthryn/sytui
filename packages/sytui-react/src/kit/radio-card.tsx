/** @jsxRuntime classic */
/** @jsx React.createElement */
// Classic runtime: the module graph must not link react/jsx-runtime before the
// public entrypoint has checked the installed React version.
import * as React from "react";
import type { ReactElement, ReactNode } from "react";
import { cx } from "@sytui/ui";
import { Button, Column, Row, Text } from "../catalogue.ts";
import { partProps, type KitPartStyles, type KitSurfaceProps } from "./shared.ts";

export type RadioCardPart = "root" | "indicator" | "title" | "description" | "content";

/** Default utilities of a radio card's parts; build a card from your own primitives with them. */
export function radioCardVariants(
  options: { readonly selected?: boolean } = {},
): Readonly<Record<RadioCardPart, string>> {
  return {
    root: cx(
      "col gap-1 p-1 rounded-lg bg-surface focus:border-focus",
      options.selected === true ? "border-focus" : "border-border",
    ),
    indicator: options.selected === true ? "fg-focus" : "fg-muted",
    title: options.selected === true ? "fg-heading" : "fg-text",
    description: "fg-muted",
    content: "col",
  };
}

export interface RadioCardProps extends KitSurfaceProps {
  /** The option's name: its visible title and accessible name. */
  readonly label: string;
  readonly description?: string;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  /** Draw `(*)` and `( )` instead of `◉` and `○`. */
  readonly ascii?: boolean;
  /** Command run when the card is chosen by keyboard or pointer. */
  readonly commandId?: string;
  /** A preview or any richer content shown under the title. */
  readonly children?: ReactNode;
  readonly partStyles?: KitPartStyles<RadioCardPart>;
}

/** A whole-card radio option; group several in a `Row` and own the selection yourself. */
export function RadioCard({
  label,
  description,
  selected = false,
  disabled,
  ascii = false,
  commandId = "radio-card.select",
  children,
  partStyles,
  id,
  className,
  style,
}: RadioCardProps): ReactElement {
  const variants = radioCardVariants({ selected });
  const root = partProps(partStyles, "root", cx(variants.root, className), style);
  return (
    <Button
      id={id}
      label={label}
      role="radio"
      variant="ghost"
      commandId={commandId}
      disabled={disabled}
      semantics={{
        role: "radio",
        state: { checked: selected, selected },
        ...(description === undefined ? {} : { description }),
      }}
      className={root.className}
      style={root.style}
    >
      <Row className="gap-1">
        <Text
          text={selected ? (ascii ? "(*)" : "◉") : ascii ? "( )" : "○"}
          {...partProps(partStyles, "indicator", variants.indicator)}
        />
        <Text text={label} {...partProps(partStyles, "title", variants.title)} />
      </Row>
      {description === undefined ? null : (
        <Text text={description} {...partProps(partStyles, "description", variants.description)} />
      )}
      {children === undefined ? null : (
        <Column {...partProps(partStyles, "content", variants.content)}>{children}</Column>
      )}
    </Button>
  );
}
