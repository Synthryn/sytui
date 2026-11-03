import type { MediaBounds, ImageProps } from "../media.ts";
import type { VirtualizedListOptions } from "../virtualized-list.ts";

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isVirtualizedListOptions(value: unknown): value is VirtualizedListOptions<string> {
  if (!isRecord(value) || !isRecord(value.source) || !isRecord(value.viewport)) return false;
  return (
    typeof value.source.count === "number" &&
    typeof value.source.getKey === "function" &&
    typeof value.source.getItem === "function" &&
    typeof value.viewport.columns === "number" &&
    typeof value.viewport.rows === "number" &&
    typeof value.renderItem === "function"
  );
}

export function isMediaBounds(value: unknown): value is MediaBounds {
  return isRecord(value) && typeof value.columns === "number" && typeof value.rows === "number";
}

export function isImageProps(value: unknown): value is ImageProps {
  return isRecord(value) && typeof value.alt === "string" && isMediaBounds(value.bounds);
}
