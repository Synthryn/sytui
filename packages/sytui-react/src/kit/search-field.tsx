/** @jsxRuntime classic */
/** @jsx React.createElement */
// Classic runtime: the module graph must not link react/jsx-runtime before the
// public entrypoint has checked the installed React version.
import * as React from "react";
import type { ReactElement } from "react";
import { cx } from "@sytui/ui";
import { Button, Row, Text } from "../catalogue.ts";
import { GlyphIcon } from "./icon.tsx";
import { Kbd } from "./kbd.tsx";
import { partProps, type KitPartStyles, type KitSurfaceProps } from "./shared.ts";

export type SearchFieldPart = "root" | "icon" | "placeholder" | "keys";

/** Default utilities of a search field's parts; build one from your own primitives with them. */
export function searchFieldVariants(): Readonly<Record<SearchFieldPart, string>> {
  return {
    root: "row items-center gap-1 rounded-md border-border bg-canvas hover:border-focus focus:border-focus",
    icon: "fg-muted",
    placeholder: "grow min-w-0 truncate fg-muted text-left",
    keys: "",
  };
}

export interface SearchFieldProps extends KitSurfaceProps {
  readonly placeholder?: string;
  /** Shortcut hint drawn as keycaps: `["Ctrl", "K"]`. */
  readonly keys?: readonly string[];
  /** Accessible name; defaults to the placeholder. */
  readonly label?: string;
  readonly disabled?: boolean;
  /** Command run when the field is pressed, normally opening a palette or search view. */
  readonly commandId?: string;
  /** Text drawn for the search icon on cell routes. */
  readonly iconFallback?: string;
  readonly partStyles?: KitPartStyles<SearchFieldPart>;
}

/** A search box that looks like an input and acts as a button that opens search. */
export function SearchField({
  placeholder = "Search",
  keys,
  label,
  disabled,
  commandId = "search.open",
  iconFallback = "/",
  partStyles,
  id,
  className,
  style,
}: SearchFieldProps): ReactElement {
  const variants = searchFieldVariants();
  const root = partProps(partStyles, "root", cx(variants.root, className), style);
  return (
    <Button
      id={id}
      label={label ?? placeholder}
      variant="ghost"
      commandId={commandId}
      disabled={disabled}
      className={root.className}
      style={root.style}
    >
      <Row className="row items-center gap-1 grow min-w-0 px-1">
        <GlyphIcon
          name="search"
          fallback={iconFallback}
          label="search"
          {...partProps(partStyles, "icon", variants.icon)}
        />
        <Text text={placeholder} {...partProps(partStyles, "placeholder", variants.placeholder)} />
        {keys === undefined ? null : (
          <Row {...partProps(partStyles, "keys", variants.keys)}>
            <Kbd keys={keys} size="sm" />
          </Row>
        )}
      </Row>
    </Button>
  );
}
