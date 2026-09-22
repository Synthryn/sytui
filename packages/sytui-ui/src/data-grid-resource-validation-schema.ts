import { readBoundedDataGridProperties } from "./data-grid-boundary.ts";
import type { UIStyle } from "@sytui/jsx";

import {
  MAX_DATA_GRID_PROPS,
  isRecord,
  isUnknownArray,
} from "./data-grid-resource-validation-bounds.ts";

export function isUIStyleRecord(
  value: Readonly<Record<string, unknown>>,
): value is UIStyle & Readonly<Record<string, unknown>> {
  const allowed = new Set([
    "layout",
    "paint",
    "interaction",
    "glyphProfile",
    "utilities",
    "recipe",
    "variant",
    "conditions",
  ]);
  if (!hasOnlyAllowedProperties(value, allowed)) return false;
  return (
    isStyleLayout(value.layout) &&
    isStylePaint(value.paint) &&
    isStyleInteraction(value.interaction) &&
    isOptionalEnum(value.glyphProfile, ["unicode", "ascii"]) &&
    (typeof value.utilities === "undefined" ||
      typeof value.utilities === "string" ||
      isStringArray(value.utilities)) &&
    (typeof value.recipe === "undefined" || typeof value.recipe === "string") &&
    isStylePatch(value.variant) &&
    (typeof value.conditions === "undefined" || isStringArray(value.conditions))
  );
}

function isStylePatch(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  const allowed = new Set(["layout", "paint", "interaction", "glyphProfile"]);
  return (
    hasOnlyAllowedProperties(value, allowed) &&
    isStyleLayout(value.layout) &&
    isStylePaint(value.paint) &&
    isStyleInteraction(value.interaction) &&
    isOptionalEnum(value.glyphProfile, ["unicode", "ascii"])
  );
}

function isStyleLayout(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  const allowed = new Set([
    "direction",
    "width",
    "height",
    "gap",
    "padding",
    "overflow",
    "minWidth",
    "minHeight",
  ]);
  return (
    hasOnlyAllowedProperties(value, allowed) &&
    isOptionalEnum(value.direction, ["column", "row"]) &&
    isStyleLength(value.width) &&
    isStyleLength(value.height) &&
    isOptionalFiniteNumber(value.gap) &&
    isOptionalFiniteNumber(value.padding) &&
    isOptionalEnum(value.overflow, ["clip", "scroll", "visible"]) &&
    isOptionalFiniteNumber(value.minWidth) &&
    isOptionalFiniteNumber(value.minHeight)
  );
}

function isStyleLength(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case "auto":
      return hasOnlyAllowedProperties(value, new Set(["kind"]));
    case "cells":
      return (
        hasOnlyAllowedProperties(value, new Set(["kind", "value"])) && isFiniteNumber(value.value)
      );
    case "percent":
      return (
        hasOnlyAllowedProperties(value, new Set(["kind", "basisPoints"])) &&
        isFiniteNumber(value.basisPoints)
      );
    case "fraction":
      return (
        hasOnlyAllowedProperties(value, new Set(["kind", "weight"])) && isFiniteNumber(value.weight)
      );
    default:
      return false;
  }
}

function isStylePaint(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  const allowed = new Set(["foreground", "background", "emphasis", "border", "truncate"]);
  return (
    hasOnlyAllowedProperties(value, allowed) &&
    isOptionalString(value.foreground) &&
    isOptionalString(value.background) &&
    isOptionalString(value.border) &&
    (value.emphasis === undefined ||
      (isStringArray(value.emphasis) &&
        value.emphasis.every((item) =>
          ["bold", "dim", "inverse", "italic", "underline"].includes(item),
        ))) &&
    isOptionalBoolean(value.truncate)
  );
}

function isStyleInteraction(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  const allowed = new Set(["disabled", "focusable", "pointerEvents"]);
  return (
    hasOnlyAllowedProperties(value, allowed) &&
    isOptionalBoolean(value.disabled) &&
    isOptionalBoolean(value.focusable) &&
    isOptionalEnum(value.pointerEvents, ["auto", "none"])
  );
}

function isOptionalEnum(value: unknown, values: readonly string[]): boolean {
  return value === undefined || (typeof value === "string" && values.includes(value));
}

function isStringArray(value: unknown): value is readonly string[] {
  return isUnknownArray(value) && value.every((item) => typeof item === "string");
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === "boolean";
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || isFiniteNumber(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function hasOnlyAllowedProperties(
  value: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>,
): boolean {
  return readBoundedDataGridProperties(value, "DataGrid style", MAX_DATA_GRID_PROPS).every(
    ([key]) => allowed.has(key),
  );
}
