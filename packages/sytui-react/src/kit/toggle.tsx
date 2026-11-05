/** @jsxRuntime classic */
/** @jsx React.createElement */
// Classic runtime: the module graph must not link react/jsx-runtime before the
// public entrypoint has checked the installed React version.
import * as React from "react";
import type { ReactElement, ReactNode } from "react";
import { cx } from "@sytui/ui";
import { Button, Text } from "../catalogue.ts";
import { partProps, type KitPartStyles, type KitSurfaceProps } from "./shared.ts";

export type ToggleVariant = "default" | "outline";
export type TogglePart = "root" | "content";

/** Default utilities of a toggle; build a toggle from your own primitives with them. */
export function toggleVariants(
  options: { readonly variant?: ToggleVariant; readonly pressed?: boolean } = {},
): string {
  const outline = options.variant === "outline";
  return cx(
    "row px-2 rounded-md focus:border-focus",
    outline ? "border-border" : "border-surface",
    options.pressed === true
      ? "bg-raised fg-heading border-focus"
      : "bg-transparent fg-muted hover:fg-text",
  );
}

export interface ToggleProps extends KitSurfaceProps {
  /** Accessible name; also the visible text when no children are given. */
  readonly label: string;
  /** Controlled state. */
  readonly pressed?: boolean;
  readonly variant?: ToggleVariant;
  readonly disabled?: boolean;
  /** Command run when the toggle is pressed by keyboard or pointer. */
  readonly commandId?: string;
  readonly children?: ReactNode;
  readonly partStyles?: KitPartStyles<TogglePart>;
}

/** A two-state button: `pressed` is exposed as selected state to the semantic tree. */
export function Toggle({
  label,
  pressed = false,
  variant = "default",
  disabled,
  commandId = "toggle.press",
  children,
  partStyles,
  id,
  className,
  style,
}: ToggleProps): ReactElement {
  const root = partProps(
    partStyles,
    "root",
    cx(toggleVariants({ variant, pressed }), className),
    style,
  );
  return (
    <Button
      id={id}
      label={label}
      variant="ghost"
      commandId={commandId}
      disabled={disabled}
      semantics={{ role: "button", state: { selected: pressed } }}
      className={root.className}
      style={root.style}
    >
      {children ?? <Text text={label} {...partProps(partStyles, "content", "")} />}
    </Button>
  );
}
