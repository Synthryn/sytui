/** @jsxRuntime classic */
/** @jsx React.createElement */
// Classic runtime: the module graph must not link react/jsx-runtime before the
// public entrypoint has checked the installed React version.
import * as React from "react";
import type { ReactElement } from "react";
import { cx } from "@sytui/ui";
import { Row, Text } from "../catalogue.ts";
import { partProps, type KitPartStyles, type KitSurfaceProps } from "./shared.ts";

export type KbdSize = "sm" | "md";
export type KbdPart = "root" | "key";

/** Default utilities of a keycap's parts; build a keycap from your own primitives with them. */
export function kbdVariants(size: KbdSize = "md"): Readonly<Record<KbdPart, string>> {
  return {
    root: "row gap-1",
    key: cx("bg-raised fg-muted rounded", size === "sm" ? "px-0" : "px-1"),
  };
}

export interface KbdProps extends KitSurfaceProps {
  /** One keycap per entry, in order: `["Ctrl", "K"]`. */
  readonly keys: readonly string[];
  readonly size?: KbdSize;
  readonly partStyles?: KitPartStyles<KbdPart>;
}

/** Keyboard keycaps, quiet by default so they sit beside labels and buttons. */
export function Kbd({
  keys,
  size = "md",
  partStyles,
  id,
  className,
  style,
}: KbdProps): ReactElement {
  const variants = kbdVariants(size);
  const root = partProps(partStyles, "root", cx(variants.root, className), style);
  return (
    <Row id={id} className={root.className} style={root.style}>
      {keys.map((key, index) => (
        <Text
          key={`${String(index)}:${key}`}
          text={key}
          {...partProps(partStyles, "key", variants.key)}
        />
      ))}
    </Row>
  );
}
