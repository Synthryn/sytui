/** @jsxRuntime classic */
/** @jsx React.createElement */
// Classic runtime: the module graph must not link react/jsx-runtime before the
// public entrypoint has checked the installed React version.
import * as React from "react";
import type { ReactElement, ReactNode } from "react";
import { cx } from "@sytui/ui";
import { Button, Column, Row, Text } from "../catalogue.ts";
import { GlyphIcon } from "./icon.tsx";
import { partProps, type KitPartStyles, type KitSurfaceProps } from "./shared.ts";

export type NavItemPart = "root" | "marker" | "icon" | "label" | "trailing";
export type NavListPart = "root" | NavItemPart;

/** Default utilities of a nav row's parts; build a nav row from your own primitives with them. */
export function navItemVariants(
  options: { readonly selected?: boolean; readonly disabled?: boolean } = {},
): Readonly<Record<NavItemPart, string>> {
  const selected = options.selected === true;
  return {
    root: cx(
      "h-1 p-0 border-0 rounded-none w-full",
      selected ? "bg-raised" : "bg-transparent hover:bg-raised",
    ),
    marker: "fg-focus",
    icon: selected ? "fg-focus" : "fg-muted",
    label: cx("grow min-w-0 truncate text-left", selected ? "fg-heading bold" : "fg-text"),
    trailing: "fg-muted pr-1",
  };
}

export interface NavItemProps extends KitSurfaceProps {
  readonly label: string;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  /** Command run when the row is chosen by keyboard or pointer. */
  readonly commandId?: string;
  /** Bundled vector icon name; omit for a text-only row. */
  readonly icon?: string;
  /** Text drawn for the icon on cell routes. */
  readonly iconFallback?: string;
  /** Muted trailing text, such as a count or a time. */
  readonly count?: number | string;
  /** Richer trailing content, for example a `Chip`; shown after `count`. */
  readonly badge?: ReactNode;
  readonly partStyles?: KitPartStyles<NavItemPart>;
}

/** One sidebar row; the selected row is raised and carries the theme's selection marker. */
export function NavItem({
  label,
  selected = false,
  disabled,
  commandId = "nav.select",
  icon,
  iconFallback,
  count,
  badge,
  partStyles,
  id,
  className,
  style,
}: NavItemProps): ReactElement {
  const variants = navItemVariants({ selected, disabled });
  const root = partProps(partStyles, "root", cx(variants.root, className), style);
  return (
    <Button
      id={id}
      label={label}
      variant="ghost"
      commandId={commandId}
      disabled={disabled}
      semantics={{ role: "button", name: label, state: { selected } }}
      className={root.className}
      style={root.style}
    >
      <Row className="row items-center gap-1 w-full min-w-0">
        {/* The renderer swaps the marker for `>` on ASCII routes. */}
        <Text
          text={selected ? "▸" : " "}
          glyph="selection"
          {...partProps(partStyles, "marker", variants.marker)}
        />
        {icon === undefined ? null : (
          <GlyphIcon
            name={icon}
            fallback={iconFallback}
            label={label}
            {...partProps(partStyles, "icon", variants.icon)}
          />
        )}
        <Text text={label} {...partProps(partStyles, "label", variants.label)} />
        {count === undefined ? null : (
          <Text text={String(count)} {...partProps(partStyles, "trailing", variants.trailing)} />
        )}
        {badge === undefined ? null : <Row className="shrink-0">{badge}</Row>}
      </Row>
    </Button>
  );
}

export interface NavListItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly iconFallback?: string;
  readonly count?: number | string;
  readonly badge?: ReactNode;
  readonly disabled?: boolean;
  /** Overrides the list's `commandId` for this row. */
  readonly commandId?: string;
}

export interface NavListProps extends KitSurfaceProps {
  readonly items: readonly NavListItem[];
  readonly selectedId?: string;
  /** Accessible name of the list. */
  readonly label?: string;
  /** Command run when a row without its own `commandId` is chosen. */
  readonly commandId?: string;
  readonly partStyles?: KitPartStyles<NavListPart>;
}

/** A vertical list of `NavItem` rows; the caller owns the selection. */
export function NavList({
  items,
  selectedId,
  label = "navigation",
  commandId = "nav.select",
  partStyles,
  id,
  className,
  style,
}: NavListProps): ReactElement {
  const root = partProps(partStyles, "root", cx("col gap-0", className), style);
  return (
    <Column id={id} label={label} className={root.className} style={root.style}>
      {items.map((item) => (
        <NavItem
          key={item.id}
          id={id === undefined ? undefined : `${String(id)}.${item.id}`}
          label={item.label}
          icon={item.icon}
          iconFallback={item.iconFallback}
          count={item.count}
          badge={item.badge}
          disabled={item.disabled}
          selected={item.id === selectedId}
          commandId={item.commandId ?? commandId}
          partStyles={partStyles}
        />
      ))}
    </Column>
  );
}
