#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ENTRY_TOKEN_PROJECTIONS,
  PROPERTY_ONLY_UTILITY_TARGETS,
  entryProjectionMetadataErrors,
  nonEntryProjectionMetadataErrors,
} from "./tailwind-terminal-mapping-projections.mjs";

export const ROOT = join(import.meta.dirname, "..");
export const MANIFEST_PATH = join(ROOT, "spec", "tailwind-terminal-mapping.json");
export const INVENTORY_PATH = join(ROOT, "spec", "tailwind-compat.json");
export const STYLE_CATALOG_PATH = join(ROOT, "spec", "sytui", "styleir-layout-catalog.json");

function compareOrdinal(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export const CLASSIFICATIONS = Object.freeze([
  "exact-cell",
  "exact-rich",
  "approximated-cell-fallback",
  "semantic-only",
  "conditional-native",
  "unsupported",
]);
export const ROUTES = Object.freeze(["cell", "cell-fallback", "paintir", "semantic", "diagnostic"]);
export const MAPPING_CAPABILITIES = Object.freeze([
  "none",
  "truecolor",
  "mouse",
  "pixel-geometry",
  "synchronized-output",
  "media",
  "composited-media",
  "interactive-graphics",
  "remote-session",
  "native-motion-authoring",
]);
export const NATIVE_MOTION_AUTHORING_CAPABILITY = "native-motion-authoring";
export const DIAGNOSTIC_CODES = Object.freeze({
  "exact-cell": "SYTUI_STYLE_MAPPING_EXACT_CELL",
  "exact-rich": "SYTUI_STYLE_MAPPING_EXACT_RICH",
  "approximated-cell-fallback": "SYTUI_STYLE_MAPPING_CELL_FALLBACK",
  "semantic-only": "SYTUI_STYLE_MAPPING_SEMANTIC_ONLY",
  "conditional-native": "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
  unsupported: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
});

const ROUTE_REASONS = Object.freeze({
  "exact-cell": "StyleIR lowers this namespace to deterministic terminal-cell semantics.",
  "exact-rich": "StyleIR retains this namespace as a typed PaintIR intent.",
  "approximated-cell-fallback":
    "The bounded cell approximation is explicit; no unsupported rich route is claimed.",
  "semantic-only": "The value changes terminal state or capability evaluation, not paint geometry.",
  "conditional-native":
    "The typed motion artifact is available when a native motion authoring adapter is supplied.",
  unsupported: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
});
export const DIAGNOSTIC_TEXT = Object.freeze({
  "exact-cell": {
    reason: "The namespace has a deterministic cell representation.",
    remedy: "Use the mapped StyleIR value; no capability upgrade is required.",
  },
  "exact-rich": {
    reason: "The namespace is retained as a typed PaintIR rich intent.",
    remedy:
      "Use a renderer that composites PaintIR alpha; ANSI output requires an opaque or other cell-safe alternative.",
  },
  "approximated-cell-fallback": {
    reason: "Rich detail is retained where available and the cell fallback is explicit.",
    remedy: "Accept the documented cell approximation or request a rich-capable route.",
  },
  "semantic-only": {
    reason: "The namespace affects state, routing, or selection rather than terminal paint.",
    remedy: "Bind the value to a supported state, capability, or route condition.",
  },
  "conditional-native": {
    reason: "The typed motion artifact requires a native motion authoring adapter.",
    remedy: "Provide a native motion authoring adapter or handle the stable diagnostic explicitly.",
  },
  unsupported: {
    reason: "The namespace has no safe terminal or PaintIR representation.",
    remedy:
      "Replace the property with a supported terminal utility or handle the diagnostic explicitly.",
  },
});
export const UNMATCHED_VARIANT_REASON = "No matching StyleIR variant contract exists.";
const CANONICAL_OPACITY_TOKEN = /^\.opacity-(\d+)$/u;
const CANONICAL_GAP_ENTRY = /^\.gap-0(?: \/ \.gap-\*)?$/u;
const CANONICAL_BG_OPACITY_ENTRY = /^\.bg-opacity-\d+$/u;
const CANONICAL_BORDER_OPACITY_ENTRY = /^\.border-opacity-\d+(?: \/ border-\*-#)?$/u;
const CANONICAL_TEXT_OPACITY_ENTRY = /^\.text-opacity-\d+$/u;
const CANONICAL_PADDING_ENTRY = /^\.p(?:x|y|s|e|bs|be|t|r|b|l)?-/u;
const CANONICAL_MIN_CELL_ENTRY = /^\.min-(?:h|w)-0$/u;
const CANONICAL_RADIUS_ENTRY =
  /^\.rounded(?: \/ \.rounded-\*|(?:-(?:t|r|b|l|s|e|tl|tr|br|bl|ss|se|ee|es))?-(?:none|sm|md|lg|xl|2xl|3xl|full|\d+))$/u;
/** Gradient shapes and opaque color stops the rich renderer draws. */
const ADMITTED_GRADIENT_ENTRY =
  /^\.(?:bg-gradient-to-(?:t|tr|r|br|b|bl|l|tl)|(?:from|via|to)-(?:black|white|[a-z]+-\d+))$/u;
/** Shadow presets that lower to typed rich shadows. */
const ADMITTED_SHADOW_ENTRIES = new Set([
  ".shadow",
  ".shadow-2xs",
  ".shadow-xs",
  ".shadow-sm",
  ".shadow-md",
  ".shadow-lg",
  ".shadow-xl",
  ".shadow-2xl",
  ".shadow-inner",
  ".shadow-none",
]);
const CANONICAL_BORDER_GEOMETRY_ENTRY = /^\.border(?:-(?:0|1|2|4|8))?$/u;
const CANONICAL_BORDER_SIDE_ENTRY = /^\.border-(?:x|y|b|l|r|t)(?:-(?:0|1|2|4|8))?$/u;
const CANONICAL_UNSUPPORTED_COLOR_ENTRIES = new Set([
  ".bg-current",
  ".border-transparent",
  ".border-current",
  ".text-transparent",
  ".text-current",
]);
const CANONICAL_UNSUPPORTED_BORDER_ENTRIES = new Set([".border-*-# / .border-t-2"]);

// These aliases are terminal utilities, not a claim that their full CSS
// property namespaces are executable. Classify only concrete supported tokens.
const TERMINAL_UTILITY_PROPERTIES = Object.freeze({
  "flex-col": "flex-direction",
  "flex-row": "flex-direction",
  "font-bold": "font-weight",
  truncate: "text-overflow",
  underline: "text-decoration",
  italic: "font-style",
});

const EXECUTABLE_TEXT_ALIGNMENT_UTILITIES = new Set([
  "text-center",
  "text-end",
  "text-left",
  "text-right",
  "text-start",
]);

// Property registration is broader than the executable Tailwind utility
// surface. Keep alignment namespaces exact only for the concrete terminal
// utilities implemented by the runtime; safe, baseline, justify-items, and
// other browser-only variants remain diagnostics.
const EXECUTABLE_ALIGNMENT_UTILITIES = new Set([
  "items-center",
  "items-end",
  "items-start",
  "items-stretch",
  "justify-around",
  "justify-between",
  "justify-center",
  "justify-end",
  "justify-evenly",
  "justify-start",
]);

// The catalog registers these CSS properties, but the public utility route
// deliberately rejects the corresponding Tailwind namespaces. Keep the
// mapping diagnostic instead of materializing catalog registration as support.
const UNSUPPORTED_UTILITY_NAMESPACES = new Set(["pe", "ps", "z"]);
const CONDITIONAL_MOTION_PROPERTIES = new Set([
  "transition-property",
  "transition-duration",
  "transition-delay",
  "transition-timing-function",
]);

function isConditionalMotionProperty(property) {
  return CONDITIONAL_MOTION_PROPERTIES.has(property);
}

function isConditionalMotionSource(source) {
  const namespace = source?.namespace;
  if (["transition", "duration", "delay", "ease"].includes(namespace)) return true;
  const label = typeof source?.label === "string" ? source.label : "";
  return (
    (/^\.(?:transition|duration|delay|ease)-/u.test(label) &&
      !label.includes("transition-discrete") &&
      !label.includes("transition-normal")) ||
    /^\.transition(?:\s|$)/u.test(label)
  );
}

function conditionalMotionMapping() {
  return {
    classification: "conditional-native",
    route: routeForClassification("conditional-native"),
  };
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Canonical JSON used for the mapping digest; object keys are sorted recursively. */
export function canonicalJson(value) {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireString(errors, value, path) {
  if (typeof value !== "string" || value.length === 0)
    errors.push(`${path} must be a non-empty string`);
}

function requireOptionalString(errors, value, path) {
  if (value !== null && value !== undefined && (typeof value !== "string" || value.length === 0)) {
    errors.push(`${path} must be null or a non-empty string`);
  }
}

function requireStringArray(errors, value, path) {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((item) => typeof item !== "string" || item.length === 0)
  ) {
    errors.push(`${path} must be a non-empty string array`);
  }
}

function requireEnum(errors, value, allowed, path) {
  if (!allowed.includes(value)) errors.push(`${path} must be one of ${allowed.join(", ")}`);
}

function requireRoute(errors, route, path) {
  if (!isObject(route)) {
    errors.push(`${path} must be an object`);
    return;
  }
  requireEnum(errors, route.cell, ROUTES, `${path}.cell`);
  requireEnum(errors, route.rich, ROUTES, `${path}.rich`);
  requireString(errors, route.reason, `${path}.reason`);
}

function requireDiagnostic(errors, diagnostic, classification, path) {
  if (!isObject(diagnostic)) {
    errors.push(`${path} must be an object`);
    return;
  }
  requireString(errors, diagnostic.code, `${path}.code`);
  requireString(errors, diagnostic.reason, `${path}.reason`);
  requireString(errors, diagnostic.remedy, `${path}.remedy`);
  if (diagnostic.code !== DIAGNOSTIC_CODES[classification]) {
    errors.push(`${path}.code does not match ${classification}`);
  }
  if (diagnostic.reason !== DIAGNOSTIC_TEXT[classification]?.reason) {
    errors.push(`${path}.reason is unstable`);
  }
  if (diagnostic.remedy !== DIAGNOSTIC_TEXT[classification]?.remedy) {
    errors.push(`${path}.remedy is unstable`);
  }
}

function requireClassification(errors, value, path) {
  requireEnum(errors, value, CLASSIFICATIONS, path);
}

function routeForClassification(classification) {
  switch (classification) {
    case "exact-cell":
      return { cell: "cell", rich: "cell", reason: ROUTE_REASONS[classification] };
    case "exact-rich":
      return { cell: "diagnostic", rich: "paintir", reason: ROUTE_REASONS[classification] };
    case "approximated-cell-fallback":
      return {
        cell: "cell-fallback",
        rich: "diagnostic",
        reason: ROUTE_REASONS[classification],
      };
    case "semantic-only":
      return { cell: "semantic", rich: "semantic", reason: ROUTE_REASONS[classification] };
    case "conditional-native":
      return { cell: "diagnostic", rich: "diagnostic", reason: ROUTE_REASONS[classification] };
    default:
      return {
        cell: "diagnostic",
        rich: "diagnostic",
        reason: ROUTE_REASONS.unsupported,
      };
  }
}

function canonicalOpacityPercent(source) {
  const match =
    typeof source?.label === "string" ? CANONICAL_OPACITY_TOKEN.exec(source.label) : null;
  if (match === null) return null;
  const percent = Number(match[1]);
  return Number.isSafeInteger(percent) && percent >= 0 && percent <= 100 ? percent : null;
}

/** Normalize inventory labels whose source property differs from runtime semantics. */
export function canonicalEntryProperty(source, property) {
  const label = source?.label;
  const namespace = source?.namespace;
  const sourceLabel = typeof label === "string" ? label : "";
  const projection = Object.values(ENTRY_TOKEN_PROJECTIONS).find(
    (entry) => entry.label === sourceLabel,
  );
  if (sourceLabel === ".contents") return "display";
  // Gradient color stops, whatever upstream category lists them (`.from-black` is under Forms).
  if (/^\.(?:from|via|to)-[a-z]/u.test(sourceLabel)) return "background-gradient";
  if (sourceLabel === ".no-underline") return "text-decoration-line";
  if (sourceLabel === ".not-italic") return "font-style";
  if (sourceLabel === ".list-disc") return "list-style-type";
  if ([".whitespace-normal / .whitespace-*", ".whitespace-normal"].includes(sourceLabel))
    return "white-space";
  if (projection !== undefined) return projection.baseProperty;
  if (
    namespace === "transition" ||
    (sourceLabel.startsWith(".transition") &&
      !sourceLabel.includes("transition-discrete") &&
      !sourceLabel.includes("transition-normal"))
  ) {
    return "transition-property";
  }
  if (namespace === "duration" || sourceLabel.startsWith(".duration-")) {
    return "transition-duration";
  }
  if (namespace === "delay" || sourceLabel.startsWith(".delay-")) {
    return "transition-delay";
  }
  if (namespace === "ease" || sourceLabel.startsWith(".ease-")) {
    return "transition-timing-function";
  }
  if (sourceLabel.startsWith(".justify-items-") || namespace?.startsWith("justify-items-")) {
    return "justify-items";
  }
  const utility = utilityName(source);
  if (utility === "items-stretch") return "align-items";
  if (utility === "justify-start") return "justify-content";
  if (CANONICAL_GAP_ENTRY.test(sourceLabel)) return "gap";
  const terminalProperty = utility === null ? undefined : TERMINAL_UTILITY_PROPERTIES[utility];
  if (terminalProperty !== undefined) return terminalProperty;
  if (CANONICAL_BG_OPACITY_ENTRY.test(sourceLabel)) return "background-opacity";
  if (CANONICAL_BORDER_OPACITY_ENTRY.test(sourceLabel)) return "border-opacity";
  if (CANONICAL_TEXT_OPACITY_ENTRY.test(sourceLabel)) return "text-opacity";
  if (canonicalOpacityPercent(source) !== null) return "opacity";

  if (namespace !== undefined) {
    const namespaceProperty = {
      gap: "gap",
      h: "height",
      height: "height",
      p: "padding",
      pb: "padding-bottom",
      pbe: "padding-block",
      pbs: "padding-block",
      pe: "padding-inline",
      pl: "padding-left",
      pr: "padding-right",
      ps: "padding-inline",
      pt: "padding-top",
      px: "padding-inline",
      py: "padding-block",
      w: "width",
      width: "width",
      z: "z-index",
    }[namespace];
    if (namespaceProperty !== undefined) return namespaceProperty;
  }

  if (sourceLabel.startsWith(".max-h-")) return "max-height";
  if (sourceLabel.startsWith(".min-h-")) return "min-height";
  if (sourceLabel.startsWith(".h-")) return "height";
  if (sourceLabel.startsWith(".max-w-")) return "max-width";
  if (sourceLabel.startsWith(".min-w-")) return "min-width";
  if (sourceLabel.startsWith(".w-")) return "width";

  if (CANONICAL_PADDING_ENTRY.test(sourceLabel)) {
    const prefix = sourceLabel.slice(1).split("-", 1)[0];
    const paddingProperty = {
      p: "padding",
      pb: "padding-bottom",
      pbe: "padding-block",
      pbs: "padding-block",
      pl: "padding-left",
      pr: "padding-right",
      pt: "padding-top",
      px: "padding-inline",
      py: "padding-block",
    }[prefix];
    if (paddingProperty !== undefined) return paddingProperty;
  }

  if (CANONICAL_RADIUS_ENTRY.test(sourceLabel)) return "border-radius";
  if (
    source?.category === "Borders" &&
    /^\.border-(?:solid|dashed|dotted|double|hidden|none|collapse|separate)$/u.test(sourceLabel)
  ) {
    return null;
  }
  if (source?.category === "Borders" && isBorderGeometryLabel(sourceLabel)) {
    return borderGeometryProperty(sourceLabel);
  }
  if (
    source?.category === "Borders" &&
    /^\.border-(?:solid|dashed|dotted|double|hidden|none|collapse|separate)$/u.test(sourceLabel)
  ) {
    return null;
  }
  if (CANONICAL_UNSUPPORTED_BORDER_ENTRIES.has(sourceLabel)) return property;

  if (sourceLabel.startsWith(".bg-") && source?.category === "Colors") {
    return "background-color";
  }
  if (sourceLabel.startsWith(".border-") && source?.category === "Borders") {
    return "border-color";
  }
  const spacingLabel = typeof label === "string" ? label : "";
  if (source?.category === "Spacing") {
    if (spacingLabel.includes("space-x") && spacingLabel.includes("space-y")) return null;
    if (spacingLabel.includes("space-x")) return "margin-inline";
    if (spacingLabel.includes("space-y")) return "margin-block";
  }
  return property;
}

function isBorderGeometryLabel(label) {
  return (
    CANONICAL_BORDER_GEOMETRY_ENTRY.test(label) ||
    /^\.border-(?:collapse|separate)$/u.test(label) ||
    CANONICAL_BORDER_SIDE_ENTRY.test(label)
  );
}

function borderGeometryProperty(label) {
  if (/^\.border(?:-(?:0|1|2|4|8))?$/u.test(label)) return "border-width";
  const side = /^\.border-(x|y|b|l|r|t)(?:-(?:0|1|2|4|8))?$/u.exec(label)?.[1];
  if (side === "x" || side === "y") return "border-width";
  return (
    {
      b: "border-bottom-width",
      l: "border-left-width",
      r: "border-right-width",
      t: "border-top-width",
    }[side] ?? "border-width"
  );
}

function utilityName(source) {
  if (typeof source?.label === "string") {
    const label = source.label.startsWith(".") ? source.label.slice(1) : source.label;
    if (!label.includes("/") && !label.includes(" ")) return label;
  }
  if (typeof source?.namespace === "string") return source.namespace;
  return null;
}

export function expectedCatalogMapping(entry) {
  if (!entry)
    return { classification: "unsupported", route: routeForClassification("unsupported") };
  if (isConditionalMotionProperty(entry.name)) return conditionalMotionMapping();
  if (entry.support === "unsupported") {
    return { classification: "unsupported", route: routeForClassification("unsupported") };
  }
  if (entry.access === "context-only") {
    return { classification: "semantic-only", route: routeForClassification("semantic-only") };
  }
  if (entry.cellOutcome === "direct" && entry.richOutcome === "cell") {
    return { classification: "exact-cell", route: routeForClassification("exact-cell") };
  }
  if (
    entry.cellOutcome === "unsupported" &&
    entry.richOutcome === "composited-media" &&
    entry.capability === "composited-media"
  ) {
    return { classification: "exact-rich", route: routeForClassification("exact-rich") };
  }
  if (entry.cellOutcome === "approximation") {
    return {
      classification: "approximated-cell-fallback",
      route:
        entry.richOutcome === "composited-media"
          ? {
              cell: "cell-fallback",
              rich: "paintir",
              reason: "The typed PaintIR intent retains its explicit cell fallback.",
            }
          : routeForClassification("approximated-cell-fallback"),
    };
  }
  if (entry.cellOutcome === "unsupported" && entry.richOutcome === "paintir") {
    return { classification: "exact-rich", route: routeForClassification("exact-rich") };
  }
  return { classification: "unsupported", route: routeForClassification("unsupported") };
}

export function expectedRequiredCapabilities(entry) {
  if (!entry) return ["none"];
  if (expectedCatalogMapping(entry).classification === "conditional-native") {
    return [NATIVE_MOTION_AUTHORING_CAPABILITY];
  }
  return entry.capability === "none" ? ["none"] : [entry.capability];
}

/**
 * Return the mapping for one concrete Tailwind token. Most tokens inherit the
 * StyleIR property's route, but pixel and viewport width/height tokens are
 * explicit cell fallbacks rather than exact cell lengths.
 */
export function expectedEntryMapping(source, property, catalogEntries) {
  const mappedProperty = canonicalEntryProperty(source, property);
  const label = source?.label;
  const utility = utilityName(source);
  // Only the gradient and shadow utilities that lower to typed rich paint.
  if (
    (mappedProperty === "background-gradient" && !ADMITTED_GRADIENT_ENTRY.test(label ?? "")) ||
    (mappedProperty === "box-shadow" && !ADMITTED_SHADOW_ENTRIES.has(label ?? ""))
  ) {
    return { classification: "unsupported", route: routeForClassification("unsupported") };
  }
  if (isConditionalMotionProperty(mappedProperty)) {
    return isConditionalMotionSource(source)
      ? conditionalMotionMapping()
      : { classification: "unsupported", route: routeForClassification("unsupported") };
  }
  if (
    utility !== null &&
    (utility.startsWith("items-") || utility.startsWith("justify-")) &&
    !EXECUTABLE_ALIGNMENT_UTILITIES.has(utility)
  ) {
    return { classification: "unsupported", route: routeForClassification("unsupported") };
  }
  if (
    mappedProperty === "text-align" &&
    (utility === null || !EXECUTABLE_TEXT_ALIGNMENT_UTILITIES.has(utility))
  ) {
    return { classification: "unsupported", route: routeForClassification("unsupported") };
  }
  if (source?.namespace !== undefined && UNSUPPORTED_UTILITY_NAMESPACES.has(source.namespace)) {
    return { classification: "unsupported", route: routeForClassification("unsupported") };
  }
  if (
    (typeof label === "string" && CANONICAL_UNSUPPORTED_COLOR_ENTRIES.has(label)) ||
    (typeof label === "string" && CANONICAL_UNSUPPORTED_BORDER_ENTRIES.has(label)) ||
    (mappedProperty === "background-opacity" && CANONICAL_BG_OPACITY_ENTRY.test(label ?? "")) ||
    (mappedProperty === "border-opacity" && CANONICAL_BORDER_OPACITY_ENTRY.test(label ?? "")) ||
    (mappedProperty === "text-opacity" && CANONICAL_TEXT_OPACITY_ENTRY.test(label ?? ""))
  ) {
    return { classification: "unsupported", route: routeForClassification("unsupported") };
  }
  const terminalProperty = utility === null ? undefined : TERMINAL_UTILITY_PROPERTIES[utility];
  if (terminalProperty !== undefined && mappedProperty === terminalProperty) {
    return { classification: "exact-cell", route: routeForClassification("exact-cell") };
  }
  if (typeof label === "string" && CANONICAL_MIN_CELL_ENTRY.test(label)) {
    return { classification: "exact-cell", route: routeForClassification("exact-cell") };
  }
  if (PROPERTY_ONLY_UTILITY_TARGETS.includes(mappedProperty)) {
    return { classification: "unsupported", route: routeForClassification("unsupported") };
  }
  if (canonicalOpacityPercent(source) === 100) {
    return {
      classification: "exact-cell",
      route: routeForClassification("exact-cell"),
    };
  }
  if (
    (mappedProperty === "width" && (source?.label === ".w-px" || source?.label === ".w-screen")) ||
    (mappedProperty === "height" && (source?.label === ".h-px" || source?.label === ".h-screen"))
  ) {
    return {
      classification: "approximated-cell-fallback",
      route: {
        ...routeForClassification("approximated-cell-fallback"),
        rich: "cell",
      },
    };
  }
  return expectedCatalogMapping(catalogEntries.get(mappedProperty));
}

/** Project only the reviewed literal token for a canonical family. */
export function expectedEntryTokenMappings(source, index, catalogEntries) {
  const projection = ENTRY_TOKEN_PROJECTIONS[index];
  if (projection === undefined) return [];

  const literalSource = { ...source, label: projection.tokens[0] };
  const literalProperty = projection.literalProperty;
  const expected = expectedEntryMapping(literalSource, literalProperty, catalogEntries);
  const diagnostic = DIAGNOSTIC_TEXT[expected.classification];
  return [
    {
      tokenIndex: 0,
      property: literalProperty,
      classification: expected.classification,
      route: expected.route,
      diagnostic: {
        code: DIAGNOSTIC_CODES[expected.classification],
        reason: diagnostic.reason,
        remedy: diagnostic.remedy,
      },
    },
  ];
}

function variantMatchesPattern(pattern, value) {
  let patternCursor = 0;
  let valueCursor = 0;
  while (patternCursor < pattern.length) {
    const open = pattern.indexOf("<", patternCursor);
    if (open < 0) return value.slice(valueCursor) === pattern.slice(patternCursor);
    const literal = pattern.slice(patternCursor, open);
    if (!value.slice(valueCursor).startsWith(literal)) return false;
    valueCursor += literal.length;
    const close = pattern.indexOf(">", open);
    if (close < 0) return false;
    const nextOpen = pattern.indexOf("<", close + 1);
    if (nextOpen < 0) {
      const suffix = pattern.slice(close + 1);
      const remaining = value.slice(valueCursor);
      if (!remaining.endsWith(suffix)) return false;
      return remaining.slice(0, remaining.length - suffix.length).length > 0;
    }
    const nextLiteral = pattern.slice(close + 1, nextOpen);
    const nextLiteralStart = value.slice(valueCursor).indexOf(nextLiteral);
    if (nextLiteralStart <= 0) return false;
    valueCursor += nextLiteralStart + nextLiteral.length;
    patternCursor = nextOpen;
  }
  return valueCursor === value.length;
}

export function matchVariantCatalogVariant(source, catalogVariants) {
  if (!Array.isArray(catalogVariants) || typeof source?.name !== "string") return null;
  const exact = catalogVariants.find((contract) => contract.prefix === source.name);
  if (exact) return exact;
  return (
    catalogVariants.find(
      (contract) =>
        contract.prefix.includes("<") && variantMatchesPattern(contract.prefix, source.name),
    ) ?? null
  );
}

export function expectedVariantMapping(source, catalogVariants) {
  const contract = matchVariantCatalogVariant(source, catalogVariants);
  if (!contract) {
    return {
      catalogPrefix: null,
      property: null,
      dependency: null,
      requiredCapability: null,
      exactTier: null,
      unknownPolicy: null,
      generation: null,
      supported: false,
      supportReason: UNMATCHED_VARIANT_REASON,
      dependencies: [],
      classification: "unsupported",
      route: routeForClassification("unsupported"),
    };
  }
  const supported = contract.supported === true;
  return {
    catalogPrefix: contract.prefix,
    property: supported && contract.property ? contract.property : null,
    dependency: contract.dependency,
    requiredCapability: contract.requiredCapability,
    exactTier: contract.exactTier,
    unknownPolicy: contract.unknownPolicy,
    generation: contract.generation,
    supported,
    supportReason: contract.supportReason ?? null,
    dependencies: [...contract.dependencies],
    classification: supported ? "semantic-only" : "unsupported",
    route: routeForClassification(supported ? "semantic-only" : "unsupported"),
  };
}

function validateRouteForClassification(errors, classification, route, path, propertyOrRoute) {
  const expected =
    propertyOrRoute !== null && typeof propertyOrRoute === "object"
      ? propertyOrRoute
      : routeForClassification(classification);
  if (route?.cell !== expected.cell || route?.rich !== expected.rich) {
    if (classification === "unsupported") {
      errors.push(`${path} unsupported mappings must diagnose both routes`);
    } else if (classification === "semantic-only") {
      errors.push(`${path} semantic-only mappings must use the semantic route`);
    } else if (classification === "approximated-cell-fallback") {
      errors.push(`${path} approximated mappings must use the cell-fallback route`);
    } else if (classification === "exact-rich") {
      errors.push(`${path} exact-rich mappings must use PaintIR on the rich route`);
    } else {
      errors.push(`${path} route does not match its classification`);
    }
  }
  if (route?.reason !== expected.reason) errors.push(`${path} route reason is unstable`);
}

function validateCatalogRoute(errors, mapping, catalogEntries, path, source) {
  const property = mapping.property;
  requireOptionalString(errors, property, `${path}.property`);
  if (property === null || property === undefined) {
    if (mapping.classification !== "unsupported") {
      errors.push(`${path} without a StyleIR property must be unsupported`);
    }
    return;
  }
  const catalogEntry = catalogEntries.get(property);
  if (!catalogEntry) {
    if (mapping.classification !== "unsupported") {
      errors.push(`${path} references an unknown StyleIR property with a supported route`);
    }
    return;
  }
  const expected = source
    ? expectedEntryMapping(source, property, catalogEntries)
    : expectedCatalogMapping(catalogEntry);
  if (mapping.classification !== expected.classification) {
    errors.push(`${path} claims unsupported StyleIR semantics`);
  }
  if (mapping.route?.cell !== expected.route.cell || mapping.route?.rich !== expected.route.rich) {
    if (expected.classification === "unsupported") {
      errors.push(`${path} unsupported StyleIR entry cannot claim a route`);
    } else {
      errors.push(`${path} route disagrees with StyleIR catalog`);
    }
  }
}

function requireExactKeys(errors, value, expected, path) {
  if (!isObject(value)) {
    errors.push(`${path} must be an object`);
    return;
  }
  const actualKeys = Object.keys(value).toSorted(compareOrdinal);
  const expectedKeys = [...expected].toSorted(compareOrdinal);
  if (
    actualKeys.length !== expectedKeys.length ||
    actualKeys.some((key, index) => key !== expectedKeys[index])
  ) {
    errors.push(`${path} has unexpected fields`);
  }
}

function validateEntryTokenMappings(errors, mapping, source, index, catalogEntries) {
  const path = `entries[${index}].tokenMappings`;
  const projection = ENTRY_TOKEN_PROJECTIONS[index];
  const actual = mapping.tokenMappings;
  errors.push(...entryProjectionMetadataErrors(mapping, source, index));
  if (projection === undefined) return;
  const expectedBase = expectedEntryMapping(source, projection.baseProperty, catalogEntries);
  if (mapping.property !== projection.baseProperty) {
    errors.push(`entries[${index}].property must preserve its fail-closed base mapping`);
  }
  if (
    mapping.classification !== expectedBase.classification ||
    mapping.route?.cell !== expectedBase.route.cell ||
    mapping.route?.rich !== expectedBase.route.rich
  ) {
    errors.push(`entries[${index}] must preserve its fail-closed base mapping`);
  }
  const expected = expectedEntryTokenMappings(source, index, catalogEntries);
  if (!Array.isArray(actual)) {
    errors.push(`${path} must contain exactly the canonical literal projection`);
    return;
  }
  if (actual.length !== expected.length) {
    errors.push(`${path} must contain exactly the canonical literal projection`);
  }

  const seen = new Set();
  for (const [projectionIndex, value] of actual.entries()) {
    const itemPath = `${path}[${projectionIndex}]`;
    if (!isObject(value)) {
      errors.push(`${itemPath} must be an object`);
      continue;
    }
    requireExactKeys(
      errors,
      value,
      ["classification", "diagnostic", "property", "route", "tokenIndex"],
      itemPath,
    );
    if (!Number.isSafeInteger(value.tokenIndex) || value.tokenIndex < 0) {
      errors.push(`${itemPath}.tokenIndex must be a non-negative integer`);
    } else {
      if (seen.has(value.tokenIndex))
        errors.push(`${path} has duplicate tokenIndex ${value.tokenIndex}`);
      seen.add(value.tokenIndex);
      if (value.tokenIndex >= (source.tokens?.length ?? 0)) {
        errors.push(`${itemPath}.tokenIndex is out of range`);
      } else if (/[<>*]/u.test(source.tokens?.[value.tokenIndex] ?? "")) {
        errors.push(`${itemPath}.tokenIndex must select a literal token`);
      }
    }

    const expectedMapping = expected[projectionIndex];
    if (expectedMapping === undefined) {
      errors.push(`${path} has an extra projection`);
      continue;
    }
    if (value.tokenIndex !== expectedMapping.tokenIndex) {
      errors.push(`${itemPath}.tokenIndex does not match the canonical literal token`);
    }
    requireOptionalString(errors, value.property, `${itemPath}.property`);
    if (value.property !== expectedMapping.property) {
      errors.push(`${itemPath}.property does not match the canonical literal token`);
    }
    requireClassification(errors, value.classification, `${itemPath}.classification`);
    if (value.classification !== expectedMapping.classification) {
      errors.push(`${itemPath}.classification does not match the canonical literal token`);
    }
    requireRoute(errors, value.route, `${itemPath}.route`);
    requireExactKeys(errors, value.route, ["cell", "reason", "rich"], `${itemPath}.route`);
    if (
      value.route?.cell !== expectedMapping.route.cell ||
      value.route?.rich !== expectedMapping.route.rich ||
      value.route?.reason !== expectedMapping.route.reason
    ) {
      errors.push(`${itemPath}.route does not match the canonical literal token`);
    }
    requireDiagnostic(errors, value.diagnostic, value.classification, `${itemPath}.diagnostic`);
    requireExactKeys(
      errors,
      value.diagnostic,
      ["code", "reason", "remedy"],
      `${itemPath}.diagnostic`,
    );
    if (
      value.diagnostic?.code !== expectedMapping.diagnostic.code ||
      value.diagnostic?.reason !== expectedMapping.diagnostic.reason ||
      value.diagnostic?.remedy !== expectedMapping.diagnostic.remedy
    ) {
      errors.push(`${itemPath}.diagnostic does not match the canonical literal token`);
    }
  }
}

function validateMappedCollections(errors, manifest, inventory, styleCatalog) {
  errors.push(...nonEntryProjectionMetadataErrors(manifest));
  const catalogEntries = new Map(
    (Array.isArray(styleCatalog.entries) ? styleCatalog.entries : []).map((entry) => [
      entry.name,
      entry,
    ]),
  );
  const catalogVariants = Array.isArray(styleCatalog.variantInventory)
    ? styleCatalog.variantInventory
    : [];
  const inventoryEntries = Array.isArray(inventory.entries) ? inventory.entries : [];
  if (!Array.isArray(manifest.entries) || manifest.entries.length !== inventoryEntries.length) {
    errors.push("entries must have one mapping per canonical inventory entry");
  } else {
    const labels = new Set();
    for (const [index, source] of inventoryEntries.entries()) {
      const entry = manifest.entries[index];
      const path = `entries[${index}]`;
      if (!isObject(entry)) {
        errors.push(`${path} must be an object`);
        continue;
      }
      if (entry.label !== source.label) errors.push(`${path}.label does not match inventory order`);
      if (labels.has(entry.label)) errors.push(`${path}.label is duplicated: ${entry.label}`);
      labels.add(entry.label);
      if (JSON.stringify(entry.tokens) !== JSON.stringify(source.tokens)) {
        errors.push(`${path}.tokens do not match the canonical inventory`);
      }
      for (const key of ["kind", "category", "categories", "occurrences", "flags"]) {
        if (JSON.stringify(entry[key]) !== JSON.stringify(source[key])) {
          errors.push(`${path}.${key} does not match the canonical inventory`);
        }
      }
      requireString(errors, entry.label, `${path}.label`);
      requireStringArray(errors, entry.tokens, `${path}.tokens`);
      requireString(errors, entry.kind, `${path}.kind`);
      requireString(errors, entry.category, `${path}.category`);
      requireStringArray(errors, entry.categories, `${path}.categories`);
      requireOptionalString(errors, entry.property, `${path}.property`);
      requireClassification(errors, entry.classification, `${path}.classification`);
      requireRoute(errors, entry.route, `${path}.route`);
      requireDiagnostic(errors, entry.diagnostic, entry.classification, `${path}.diagnostic`);
      const expectedProperty = canonicalEntryProperty(source, entry.property);
      if (entry.property !== expectedProperty) {
        errors.push(`${path}.property does not match the canonical runtime mapping`);
      }
      const expected = expectedEntryMapping(source, entry.property, catalogEntries);
      validateRouteForClassification(
        errors,
        entry.classification,
        entry.route,
        path,
        expected.route,
      );
      if (
        entry.classification !== expected.classification ||
        entry.route?.cell !== expected.route.cell ||
        entry.route?.rich !== expected.route.rich
      ) {
        errors.push(`${path} does not match the canonical runtime mapping`);
      }
      validateCatalogRoute(errors, entry, catalogEntries, path, source);
      validateEntryTokenMappings(errors, entry, source, index, catalogEntries);
    }
  }

  const expectedNamespaces = Array.isArray(inventory.utilityNamespaces)
    ? inventory.utilityNamespaces
    : [];
  if (
    !Array.isArray(manifest.utilityNamespaces) ||
    manifest.utilityNamespaces.length !== expectedNamespaces.length
  ) {
    errors.push("utilityNamespaces must classify each unique canonical namespace exactly once");
  } else {
    const actual = new Map();
    for (const [index, source] of expectedNamespaces.entries()) {
      const mapping = manifest.utilityNamespaces[index];
      const path = `utilityNamespaces[${index}]`;
      if (!isObject(mapping)) {
        errors.push(`${path} must be an object`);
        continue;
      }
      requireString(errors, mapping.namespace, `${path}.namespace`);
      requireOptionalString(errors, mapping.property, `${path}.property`);
      if (actual.has(mapping.namespace))
        errors.push(`${path}.namespace is duplicated: ${mapping.namespace}`);
      actual.set(mapping.namespace, mapping);
      if (
        mapping.namespace !== source.namespace ||
        mapping.kind !== source.kind ||
        mapping.source !== source.source
      ) {
        errors.push(`${path} does not match the canonical inventory`);
      }
      requireClassification(errors, mapping.classification, `${path}.classification`);
      requireRoute(errors, mapping.route, `${path}.route`);
      requireDiagnostic(errors, mapping.diagnostic, mapping.classification, `${path}.diagnostic`);
      validateRouteForClassification(
        errors,
        mapping.classification,
        mapping.route,
        path,
        mapping.property,
      );
      validateCatalogRoute(errors, mapping, catalogEntries, path, source);
    }
    for (const source of expectedNamespaces) {
      if (!actual.has(source.namespace))
        errors.push(`namespace is unclassified: ${source.namespace}`);
    }
  }

  const expectedVariants = Array.isArray(inventory.variants) ? inventory.variants : [];
  if (!Array.isArray(manifest.variants) || manifest.variants.length !== expectedVariants.length) {
    errors.push("variants must classify every canonical variant exactly once");
  } else {
    const names = new Set();
    for (const [index, source] of expectedVariants.entries()) {
      const mapping = manifest.variants[index];
      const path = `variants[${index}]`;
      if (!isObject(mapping)) {
        errors.push(`${path} must be an object`);
        continue;
      }
      if (
        mapping.name !== source.name ||
        mapping.token !== source.token ||
        mapping.kind !== source.kind ||
        mapping.docs !== source.docs
      ) {
        errors.push(`${path} does not match the canonical inventory`);
      }
      const expected = expectedVariantMapping(source, catalogVariants);
      for (const key of [
        "catalogPrefix",
        "property",
        "dependency",
        "requiredCapability",
        "exactTier",
        "unknownPolicy",
        "generation",
        "supported",
        "supportReason",
        "dependencies",
      ]) {
        if (JSON.stringify(mapping[key]) !== JSON.stringify(expected[key])) {
          errors.push(`${path}.${key} does not match StyleIR variant catalog`);
        }
      }
      if (names.has(mapping.name)) errors.push(`${path}.name is duplicated: ${mapping.name}`);
      names.add(mapping.name);
      if (mapping.classification !== expected.classification) {
        errors.push(`${path}.classification does not match StyleIR variant support`);
      }
      requireOptionalString(errors, mapping.property, `${path}.property`);
      requireRoute(errors, mapping.route, `${path}.route`);
      requireDiagnostic(errors, mapping.diagnostic, mapping.classification, `${path}.diagnostic`);
      validateRouteForClassification(
        errors,
        mapping.classification,
        mapping.route,
        path,
        mapping.property,
      );
      if (expected.supported) {
        const property = catalogEntries.get(expected.property);
        if (!property) {
          errors.push(`${path} references a missing StyleIR variant property`);
        } else if (
          expected.catalogPrefix !== "disabled" &&
          !expected.catalogPrefix.endsWith("-disabled") &&
          property.access !== "context-only"
        ) {
          errors.push(`${path} targets an authorable StyleIR property from a supported variant`);
        }
      }
    }
  }

  const expectedAliases = Array.isArray(inventory.legacyAliases) ? inventory.legacyAliases : [];
  if (
    !Array.isArray(manifest.legacyAliases) ||
    manifest.legacyAliases.length !== expectedAliases.length
  ) {
    errors.push("legacyAliases must classify every canonical alias exactly once");
  } else {
    const labels = new Set();
    for (const [index, source] of expectedAliases.entries()) {
      const mapping = manifest.legacyAliases[index];
      const path = `legacyAliases[${index}]`;
      if (!isObject(mapping)) {
        errors.push(`${path} must be an object`);
        continue;
      }
      if (
        mapping.label !== source.label ||
        JSON.stringify(mapping.flags) !== JSON.stringify(source.flags)
      ) {
        errors.push(`${path} does not match the canonical inventory`);
      }
      if (labels.has(mapping.label)) errors.push(`${path}.label is duplicated: ${mapping.label}`);
      labels.add(mapping.label);
      requireClassification(errors, mapping.classification, `${path}.classification`);
      requireRoute(errors, mapping.route, `${path}.route`);
      requireDiagnostic(errors, mapping.diagnostic, mapping.classification, `${path}.diagnostic`);
      validateRouteForClassification(errors, mapping.classification, mapping.route, path);
    }
  }
}

function validateStyleProperties(errors, manifest, styleCatalog) {
  if (!Array.isArray(manifest.styleProperties) || manifest.styleProperties.length === 0) {
    errors.push("styleProperties must be a non-empty array");
    return;
  }
  const catalogEntries = new Map(
    (Array.isArray(styleCatalog.entries) ? styleCatalog.entries : []).map((entry) => [
      entry.name,
      entry,
    ]),
  );
  const declaredCapabilities = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  const mapped = new Set();
  for (const [index, entry] of manifest.styleProperties.entries()) {
    const path = `styleProperties[${index}]`;
    if (!isObject(entry)) {
      errors.push(`${path} must be an object`);
      continue;
    }
    requireString(errors, entry.property, `${path}.property`);
    requireString(errors, entry.namespace, `${path}.namespace`);
    if (entry.namespace !== entry.property) errors.push(`${path}.namespace must equal property`);
    if (mapped.has(entry.property))
      errors.push(`${path}.property is duplicated: ${entry.property}`);
    mapped.add(entry.property);
    requireString(errors, entry.family, `${path}.family`);
    requireClassification(errors, entry.classification, `${path}.classification`);
    requireString(errors, entry.catalogFallback, `${path}.catalogFallback`);
    requireStringArray(errors, entry.requiredCapabilities, `${path}.requiredCapabilities`);
    for (const capability of Array.isArray(entry.requiredCapabilities)
      ? entry.requiredCapabilities
      : []) {
      if (!declaredCapabilities.includes(capability)) {
        errors.push(`${path}.requiredCapabilities references an undeclared capability`);
      }
    }
    if (
      entry.classification === "conditional-native" &&
      JSON.stringify(entry.requiredCapabilities) !==
        JSON.stringify([NATIVE_MOTION_AUTHORING_CAPABILITY])
    ) {
      errors.push(`${path}.conditional-native requires native-motion-authoring`);
    }
    requireRoute(errors, entry.route, `${path}.route`);
    requireDiagnostic(errors, entry.diagnostic, entry.classification, `${path}.diagnostic`);
    const catalogEntry = catalogEntries.get(entry.property);
    validateRouteForClassification(
      errors,
      entry.classification,
      entry.route,
      path,
      expectedCatalogMapping(catalogEntry).route,
    );
    if (catalogEntry) {
      if (entry.catalogFallback !== catalogEntry.fallback) {
        errors.push(`${path}.catalogFallback disagrees with StyleIR catalog`);
      }
      const expected = expectedCatalogMapping(catalogEntry);
      if (
        JSON.stringify(entry.requiredCapabilities) !==
        JSON.stringify(expectedRequiredCapabilities(catalogEntry))
      ) {
        errors.push(`${path}.requiredCapabilities disagrees with StyleIR catalog`);
      }
      if (entry.classification !== expected.classification)
        errors.push(`${path} claims unsupported StyleIR semantics`);
      if (entry.route?.cell !== expected.route.cell || entry.route?.rich !== expected.route.rich) {
        if (expected.classification === "unsupported") {
          errors.push(`${path} unsupported StyleIR entry cannot claim a route`);
        } else {
          errors.push(`${path} route disagrees with StyleIR catalog`);
        }
      }
    } else if (entry.classification !== "unsupported") {
      errors.push(`${path} references an unknown StyleIR property with a supported route`);
    }
  }
  const catalogNames = Array.isArray(styleCatalog.idNameLock)
    ? styleCatalog.idNameLock.map((entry) => entry.name)
    : [];
  for (const name of catalogNames) {
    if (!mapped.has(name)) errors.push(`style catalog property is unclassified: ${name}`);
  }
}

/** Validate the mapping against the exact inventory bytes and current StyleIR catalog. */
export function validateMapping(manifest, inventory, styleCatalog, inventoryDigest) {
  const errors = [];
  if (!isObject(manifest)) return ["manifest must be an object"];
  if (!isObject(inventory)) return ["inventory must be an object"];
  if (!isObject(styleCatalog)) return ["style catalog must be an object"];
  if (manifest.contractId !== "sytui.tailwind-terminal-mapping")
    errors.push("contractId is invalid");
  if (manifest.revision !== "0.24") errors.push("revision must be 0.24");
  if (manifest.hashAlgorithm !== "sha256") errors.push('hashAlgorithm must be exactly "sha256"');
  if (!Array.isArray(manifest.capabilities) || manifest.capabilities.length === 0) {
    errors.push("capabilities must be a non-empty array");
  } else {
    const capabilities = new Set();
    for (const [index, capability] of manifest.capabilities.entries()) {
      requireString(errors, capability, `capabilities[${index}]`);
      if (!MAPPING_CAPABILITIES.includes(capability)) {
        errors.push(`capabilities[${index}] is not canonical`);
      }
      if (capabilities.has(capability)) errors.push(`capabilities[${index}] is duplicated`);
      capabilities.add(capability);
    }
  }
  if (manifest.styleCatalog !== `${styleCatalog.contractId}@${styleCatalog.revision}`)
    errors.push("style catalog revision drifted");
  if (manifest.inventory?.path !== "spec/tailwind-compat.json")
    errors.push("inventory path is not canonical");
  if (manifest.inventory?.schemaVersion !== inventory.schemaVersion)
    errors.push("inventory schema revision drifted");
  if (manifest.inventory?.revision !== inventory.schemaVersion)
    errors.push("inventory revision drifted");
  if (manifest.inventory?.hashAlgorithm !== "sha256")
    errors.push('inventory hashAlgorithm must be exactly "sha256"');
  if (manifest.inventory?.digest !== inventoryDigest)
    errors.push("inventory digest does not match exact inventory bytes");
  const inventoryCounts = {
    entries: Array.isArray(inventory.entries) ? inventory.entries.length : 0,
    namespaces: Array.isArray(inventory.utilityNamespaces) ? inventory.utilityNamespaces.length : 0,
    variants: Array.isArray(inventory.variants) ? inventory.variants.length : 0,
    aliases: Array.isArray(inventory.legacyAliases) ? inventory.legacyAliases.length : 0,
  };
  if (
    !isObject(manifest.inventory?.counts) ||
    Object.entries(inventoryCounts).some(([key, count]) => manifest.inventory.counts[key] !== count)
  ) {
    errors.push("inventory counts do not match the canonical inventory");
  }
  if (manifest.mappingDigest !== createMappingDigest(manifest))
    errors.push("mappingDigest is stale or non-canonical");
  if (!Array.isArray(inventory.sources) || inventory.sources.length === 0)
    errors.push("inventory sources are missing");
  for (const source of Array.isArray(inventory.sources) ? inventory.sources : []) {
    if (source.hashAlgorithm !== "sha256")
      errors.push(`inventory source ${source.id} must use sha256`);
  }
  for (const classification of CLASSIFICATIONS) {
    const descriptor = manifest.classifications?.[classification];
    if (!isObject(descriptor)) {
      errors.push(`classifications.${classification} must be an object`);
      continue;
    }
    requireString(errors, descriptor.code, `classifications.${classification}.code`);
    requireString(errors, descriptor.reason, `classifications.${classification}.reason`);
    requireString(errors, descriptor.remedy, `classifications.${classification}.remedy`);
    if (descriptor.code !== DIAGNOSTIC_CODES[classification])
      errors.push(`classifications.${classification}.code is unstable`);
    if (descriptor.reason !== DIAGNOSTIC_TEXT[classification].reason)
      errors.push(`classifications.${classification}.reason is unstable`);
    if (descriptor.remedy !== DIAGNOSTIC_TEXT[classification].remedy)
      errors.push(`classifications.${classification}.remedy is unstable`);
  }
  if (!Array.isArray(styleCatalog.variantInventory) || styleCatalog.variantInventory.length === 0) {
    errors.push("style catalog variantInventory is missing");
  } else {
    const prefixes = new Set();
    for (const [index, variant] of styleCatalog.variantInventory.entries()) {
      const path = `styleCatalog.variantInventory[${index}]`;
      if (!isObject(variant)) {
        errors.push(`${path} must be an object`);
        continue;
      }
      requireString(errors, variant.prefix, `${path}.prefix`);
      if (prefixes.has(variant.prefix)) errors.push(`${path}.prefix is duplicated`);
      prefixes.add(variant.prefix);
      requireString(errors, variant.dependency, `${path}.dependency`);
      requireString(errors, variant.requiredCapability, `${path}.requiredCapability`);
      requireString(errors, variant.unknownPolicy, `${path}.unknownPolicy`);
      requireString(errors, variant.generation, `${path}.generation`);
      if (!Array.isArray(variant.dependencies) || variant.dependencies.length === 0) {
        errors.push(`${path}.dependencies must be a non-empty array`);
      }
      if (variant.supported === false)
        requireString(errors, variant.supportReason, `${path}.supportReason`);
    }
  }
  validateMappedCollections(errors, manifest, inventory, styleCatalog);
  validateStyleProperties(errors, manifest, styleCatalog);
  return errors;
}

export function createMappingDigest(manifest) {
  const payload = Object.fromEntries(
    Object.entries(manifest).filter(([key]) => key !== "mappingDigest"),
  );
  return sha256(canonicalJson(payload));
}

export function assertMapping(
  manifest = readJson(MANIFEST_PATH),
  inventory = readJson(INVENTORY_PATH),
  styleCatalog = readJson(STYLE_CATALOG_PATH),
  inventoryDigest = sha256(readFileSync(INVENTORY_PATH)),
) {
  const errors = validateMapping(manifest, inventory, styleCatalog, inventoryDigest);
  assert.deepEqual(errors, [], errors.join("\n"));
  return manifest;
}

if (process.argv[1] === import.meta.filename) {
  const manifest = readJson(MANIFEST_PATH);
  const inventoryBytes = readFileSync(INVENTORY_PATH);
  const inventory = JSON.parse(inventoryBytes);
  const styleCatalog = readJson(STYLE_CATALOG_PATH);
  const errors = validateMapping(manifest, inventory, styleCatalog, sha256(inventoryBytes));
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(
      `tailwind terminal mapping: ${manifest.entries.length} entries, ${manifest.utilityNamespaces.length} namespaces, ${manifest.variants.length} variants`,
    );
  }
}
