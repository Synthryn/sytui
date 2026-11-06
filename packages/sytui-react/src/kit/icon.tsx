/** @jsxRuntime classic */
/** @jsx React.createElement */
// Classic runtime: the module graph must not link react/jsx-runtime before the
// public entrypoint has checked the installed React version.
import * as React from "react";
import type { ReactElement } from "react";
import { cx } from "@sytui/ui";
import { Text } from "../catalogue.ts";
import { Icon } from "../catalogue-surfaces.ts";
import { partProps, type KitPartStyles, type KitSurfaceProps } from "./shared.ts";

export type GlyphIconPart = "root" | "fallback";

/** The engine accepts icon labels of 1 to 32 printable ASCII characters. */
const MAX_LABEL = 32;

/**
 * Turn any text into a label the engine `Icon` accepts: non-ASCII and control characters
 * become `?`, the result is cut to 32 characters, and empty input yields `fallback`.
 */
export function safeIconLabel(text: string | undefined, fallback = "icon"): string {
  const clean = (text ?? "")
    .replace(/[^\u0020-\u007e]/gu, "?")
    .trim()
    .slice(0, MAX_LABEL);
  return clean === "" ? fallback : clean;
}

/** Default utilities of a glyph icon's parts; the color comes from `fg-*` utilities on the root. */
export function glyphIconVariants(): Readonly<Record<GlyphIconPart, string>> {
  return { root: "fg-muted", fallback: "" };
}

export interface GlyphIconProps extends KitSurfaceProps {
  /** Bundled vector icon painted on graphics routes, e.g. `"search"`. */
  readonly name: string;
  /** Text drawn on cell routes, e.g. `"/"`. Any text is safe: it is cut to the icon's cell width. */
  readonly fallback?: string;
  /** Accessible name; defaults to the icon name. Always reduced to a valid engine label. */
  readonly label?: string;
  /** Height in rows; the icon is two cells wide per row. */
  readonly size?: number;
  readonly partStyles?: KitPartStyles<GlyphIconPart>;
}

/** A vector icon with a text cell fallback; it occupies the same cells on every route. */
export function GlyphIcon({
  name,
  fallback,
  label,
  size = 1,
  partStyles,
  id,
  className,
  style,
}: GlyphIconProps): ReactElement {
  const variants = glyphIconVariants();
  const root = partProps(partStyles, "root", cx(variants.root, className), style);
  const width = size * 2;
  const text = (fallback ?? name)
    .replace(/[\r\n\t]/gu, " ")
    .slice(0, width)
    .padEnd(width, " ");
  return (
    <Icon
      id={id}
      name={name}
      size={size}
      label={safeIconLabel(label ?? name, "icon")}
      className={root.className}
      style={root.style}
      cellFallback={<Text text={text} {...partProps(partStyles, "fallback", variants.fallback)} />}
    />
  );
}
