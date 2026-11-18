import { createElement, type ReactNode } from "react";
import { toIntrinsicProps } from "../props-render.ts";
import type { CollectionDnd } from "./collection-dnd.ts";

const OVERLAY_PROPS = ["layer", "placementColumn", "placementRow"];

/**
 * What a collection renders besides its items while drag and drop is on: the live status that
 * announces each step, and during a pointer drag the preview overlay that follows the pointer.
 * The overlay is placed relative to the collection, so it stops at the collection's top-left
 * edge when the pointer is above or left of it.
 */
export function dragNodes(dnd: CollectionDnd): ReactNode[] {
  if (!dnd.enabled) return [];
  const nodes: ReactNode[] = [];
  const text = dnd.announcement;
  if (text !== "") {
    nodes.push(
      createElement(
        "div",
        { key: "drag-status", className: "absolute w-0 h-0 overflow-hidden" },
        createElement("span", { role: "status", "aria-live": "assertive" }, text),
      ),
    );
  }
  nodes.push(dnd.rootIndicator());
  const point = dnd.previewPoint;
  const rect = dnd.adapter.root()?.getRect() ?? null;
  if (point !== null && rect !== null) {
    const preview =
      dnd.options.renderDragPreview?.(dnd.previewItems) ??
      createElement(
        "div",
        { className: "px-1 bg-muted text-foreground" },
        createElement("span", null, dnd.previewLabel),
      );
    nodes.push(
      createElement(
        "overlay",
        toIntrinsicProps(
          {
            key: "drag-preview",
            layer: "popover",
            placementColumn: Math.max(0, point.column - rect.column + 1),
            placementRow: Math.max(0, point.row - rect.row + 1),
            "aria-hidden": true,
          },
          OVERLAY_PROPS,
        ),
        preview,
      ),
    );
  }
  return nodes;
}
