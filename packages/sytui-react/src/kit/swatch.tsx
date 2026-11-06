/** @jsxRuntime classic */
/** @jsx React.createElement */
// Classic runtime: the module graph must not link react/jsx-runtime before the
// public entrypoint has checked the installed React version.
import * as React from "react";
import type { ReactElement } from "react";
import { cx } from "@sytui/ui";
import { Button, Row, Text } from "../catalogue.ts";
import { partProps, type KitPartStyles, type KitSurfaceProps } from "./shared.ts";

export type SwatchGroupPart = "root" | "swatch" | "custom";

export interface SwatchItem {
  readonly id: string;
  /** Any colour the style system accepts, for example `#e8603c`. */
  readonly color: string;
  readonly label: string;
  /** Overrides the group's `commandId` for this swatch. */
  readonly commandId?: string;
}

/** Default utilities of a swatch group's parts. */
export function swatchVariants(
  options: { readonly selected?: boolean } = {},
): Readonly<Record<SwatchGroupPart, string>> {
  return {
    root: "row gap-1",
    swatch: cx("w-6 h-3 rounded-md", options.selected === true ? "border-focus" : "border-surface"),
    custom: "w-6 h-3 rounded-md border-border bg-transparent fg-muted",
  };
}

export interface SwatchGroupProps extends KitSurfaceProps {
  readonly items: readonly SwatchItem[];
  readonly selectedId?: string;
  readonly disabled?: boolean;
  /** Draw `x` on the selected swatch instead of `✓`. */
  readonly ascii?: boolean;
  /** Command run when a swatch without its own `commandId` is chosen. */
  readonly commandId?: string;
  /** Show a trailing `+` tile that runs this command, for a custom colour. */
  readonly customCommandId?: string;
  readonly partStyles?: KitPartStyles<SwatchGroupPart>;
}

/** Selectable colour tiles with an optional custom-colour tile. */
export function SwatchGroup({
  items,
  selectedId,
  disabled,
  ascii = false,
  commandId = "swatch.select",
  customCommandId,
  partStyles,
  id,
  className,
  style,
}: SwatchGroupProps): ReactElement {
  const root = partProps(partStyles, "root", cx(swatchVariants().root, className), style);
  return (
    <Row id={id} label="colors" className={root.className} style={root.style}>
      {items.map((item) => {
        const selected = item.id === selectedId;
        const swatch = partProps(partStyles, "swatch", swatchVariants({ selected }).swatch);
        return (
          <Button
            key={item.id}
            id={id === undefined ? undefined : `${String(id)}.${item.id}`}
            label={item.label}
            role="radio"
            variant="ghost"
            commandId={item.commandId ?? commandId}
            disabled={disabled}
            semantics={{ role: "radio", state: { checked: selected, selected } }}
            className={swatch.className}
            style={{
              ...swatch.style,
              paint: { ...swatch.style?.paint, background: item.color },
            }}
          >
            <Text text={selected ? (ascii ? "x" : "✓") : " "} className="fg-heading" />
          </Button>
        );
      })}
      {customCommandId === undefined ? null : (
        <Button
          label="custom color"
          variant="ghost"
          commandId={customCommandId}
          disabled={disabled}
          {...partProps(partStyles, "custom", swatchVariants().custom)}
        >
          <Text text="+" />
        </Button>
      )}
    </Row>
  );
}
