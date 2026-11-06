/** @jsxRuntime classic */
/** @jsx React.createElement */
// Classic runtime: the module graph must not link react/jsx-runtime before the
// public entrypoint has checked the installed React version.
import * as React from "react";
import type { ReactElement, ReactNode } from "react";
import { cx } from "@sytui/ui";
import { Button, Row, Text } from "../catalogue.ts";
import { partProps, type KitPartStyles, type KitSurfaceProps } from "./shared.ts";

export type ChipTone = "default" | "accent" | "success" | "warning" | "danger";
export type ChipSize = "sm" | "md";
export type ChipPart = "root" | "icon" | "label" | "remove";

const TONE_TEXT: Readonly<Record<ChipTone, string>> = {
  default: "fg-text",
  accent: "fg-accent",
  success: "fg-success",
  warning: "fg-warning",
  danger: "fg-danger",
};

/** Default utilities of a chip's parts; build a chip from your own primitives with them. */
export function chipVariants(
  options: { readonly tone?: ChipTone; readonly size?: ChipSize } = {},
): Readonly<Record<ChipPart, string>> {
  const tone = options.tone ?? "default";
  return {
    root: cx(
      "row items-center gap-1 bg-raised rounded-md",
      options.size === "sm" ? "px-0" : "px-1",
    ),
    icon: TONE_TEXT[tone],
    label: TONE_TEXT[tone],
    remove: "h-1 p-0 border-0 rounded-none bg-transparent fg-muted hover:fg-text",
  };
}

export interface ChipProps extends KitSurfaceProps {
  readonly label: string;
  readonly tone?: ChipTone;
  readonly size?: ChipSize;
  /** Leading content, for example a `GlyphIcon` or a status dot. */
  readonly icon?: ReactNode;
  /** Adds a remove button that runs this command; omit for a read-only chip. */
  readonly removeCommandId?: string;
  /** Accessible name of the remove button; default `Remove <label>`. */
  readonly removeLabel?: string;
  /** Draw `x` instead of `×`. */
  readonly ascii?: boolean;
  readonly partStyles?: KitPartStyles<ChipPart>;
}

/** A compact tinted pill for tags, filters and attachments, optionally removable. */
export function Chip({
  label,
  tone = "default",
  size = "md",
  icon,
  removeCommandId,
  removeLabel,
  ascii = false,
  partStyles,
  id,
  className,
  style,
}: ChipProps): ReactElement {
  const variants = chipVariants({ tone, size });
  const root = partProps(partStyles, "root", cx(variants.root, className), style);
  return (
    <Row id={id} label={label} className={root.className} style={root.style}>
      {icon === undefined ? null : (
        <Row {...partProps(partStyles, "icon", variants.icon)}>{icon}</Row>
      )}
      <Text text={label} {...partProps(partStyles, "label", variants.label)} />
      {removeCommandId === undefined ? null : (
        <Button
          label={removeLabel ?? `Remove ${label}`}
          variant="ghost"
          commandId={removeCommandId}
          {...partProps(partStyles, "remove", variants.remove)}
        >
          <Text text={ascii ? "x" : "×"} />
        </Button>
      )}
    </Row>
  );
}
