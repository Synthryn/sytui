import { compileStyle, type StyleCompileInput } from "@sytui/core";

import { colorWitnessValue } from "./tailwind-compatibility-color-fixture.ts";
import { richPaintOracle } from "./tailwind-compatibility-rich-oracles.ts";
import type {
  TailwindCompatibilityOracleEvidence,
  TailwindCompatibilityPaddingEdge,
  TailwindCompatibilityProbe,
  TailwindCompatibilityProfile,
  TailwindCompatibilityRoute,
  TailwindCompatibilitySemanticMode,
} from "./tailwind-compatibility.ts";

type SuccessfulStyleCompilation = Extract<ReturnType<typeof compileStyle>, { readonly ok: true }>;

const MAPPED_CELL_PROPERTY_VALUES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "border-width": {
    border: "1",
    "border-0": "0",
    "border-2": "2",
    "border-4": "4",
    "border-8": "8",
  },
  "border-bottom-width": { "border-b": "1", "border-b-0": "0" },
  "border-left-width": { "border-l": "1", "border-l-0": "0" },
  "border-right-width": { "border-r": "1", "border-r-0": "0" },
  "border-top-width": { "border-t": "1", "border-t-0": "0", "border-t-2": "2" },
  "flex-direction": { "flex-col": "column", "flex-row": "row" },
  "font-weight": { "font-bold": JSON.stringify(["bold"]), "font-normal": JSON.stringify([]) },
  "font-family": { "font-sans": "sans" },
  "font-size": {
    "text-xs": "1",
    "text-sm": "1",
    "text-base": "1",
    "text-lg": "1",
    "text-xl": "1",
  },
  "flex-basis": { "basis-auto": JSON.stringify({ kind: "auto" }) },
  "box-shadow": { "shadow-none": "null" },
  "text-align": {
    "text-center": "center",
    "text-end": "end",
    "text-left": "start",
    "text-right": "end",
    "text-start": "start",
  },
  "align-items": {
    "items-center": "center",
    "items-end": "end",
    "items-start": "start",
    "items-stretch": "stretch",
  },
  "justify-content": {
    "justify-around": "space-around",
    "justify-between": "space-between",
    "justify-center": "center",
    "justify-end": "end",
    "justify-evenly": "space-evenly",
    "justify-start": "start",
  },
};

const MAPPED_CELL_PROPERTY_VISIBILITY: Readonly<
  Record<string, (value: SuccessfulStyleCompilation["value"]) => boolean>
> = {
  "border-bottom-width": (value) => value.ir.paint.borderWidthsExplicit,
  "border-left-width": (value) => value.ir.paint.borderWidthsExplicit,
  "border-right-width": (value) => value.ir.paint.borderWidthsExplicit,
  "border-top-width": (value) => value.ir.paint.borderWidthsExplicit,
  "flex-direction": (value) => (["row", "column"] as const).includes(value.ir.layout.direction),
  // Cells draw bold exactly for weights the typography IR rates 600 and heavier.
  "font-weight": (value) =>
    value.ir.paint.emphasis.includes("bold") === value.ir.paint.typography.weight >= 600,
  "align-items": (value) =>
    (["start", "center", "end", "stretch"] as const).includes(value.ir.layout.align),
  "justify-content": (value) =>
    (["start", "center", "end", "space-between", "space-around", "space-evenly"] as const).includes(
      value.ir.layout.justify,
    ),
};

export type TailwindCompatibilityStyleInputFactory = (
  profile: TailwindCompatibilityProfile,
  probe: TailwindCompatibilityProbe,
  semanticActive?: boolean,
  semanticMode?: TailwindCompatibilitySemanticMode,
) => StyleCompileInput;

export function oracleForSuccess(
  probe: TailwindCompatibilityProbe,
  profile: TailwindCompatibilityProfile,
  expected: TailwindCompatibilityRoute,
  value: SuccessfulStyleCompilation["value"],
  styleInputFor: TailwindCompatibilityStyleInputFactory,
): TailwindCompatibilityOracleEvidence {
  if (expected === "diagnostic") return diagnosticOracle(probe, "unexpected-success", false);
  if (expected === "semantic") {
    const inactive = compileStyle(styleInputFor(profile, probe, false, "inactive"));
    if (!inactive.ok) return diagnosticOracle(probe, `inactive:${inactive.error.code}`, false);
    if (probe.namespace !== "hover") {
      const noOp = sameObservableOutput(value, inactive.value);
      return makeOracle({
        kind: "semantic",
        observed: !noOp,
        property: probe.property,
        noOp,
        witness: noOp ? "semantic-activation-no-op" : `semantic:${probe.namespace ?? probe.token}`,
      });
    }
    const stateOnly = compileStyle(styleInputFor(profile, probe, true, "state-only"));
    const mouseOnly = compileStyle(styleInputFor(profile, probe, true, "mouse-only"));
    if (!stateOnly.ok) return diagnosticOracle(probe, `state-only:${stateOnly.error.code}`, false);
    if (!mouseOnly.ok) return diagnosticOracle(probe, `mouse-only:${mouseOnly.error.code}`, false);
    const activeChanged = !sameObservableOutput(value, inactive.value);
    const stateOnlyInactive = sameObservableOutput(stateOnly.value, inactive.value);
    const mouseOnlyInactive = sameObservableOutput(mouseOnly.value, inactive.value);
    const observed = activeChanged && stateOnlyInactive && mouseOnlyInactive;
    return makeOracle({
      kind: "semantic",
      observed,
      property: probe.property,
      noOp: !activeChanged,
      witness: semanticWitness(activeChanged, stateOnlyInactive, mouseOnlyInactive),
    });
  }
  const baseline = compileStyle({
    ...styleInputFor(profile, probe, false, "inactive"),
    utilities: undefined,
  });
  const noOp = baseline.ok && sameObservableOutput(value, baseline.value);
  const richPaint = richPaintOracle(probe, profile, expected, value, noOp);
  if (richPaint !== null) return richPaint;
  if (expected === "paintir") {
    const intent = hasRichPaintIntent(probe, value);
    const expectedValue = expectedRichValue(probe);
    const observedValue = actualRichValue(probe, value);
    const exactValue = expectedValue === null || expectedValue === observedValue;
    return makeOracle({
      kind: "paintir",
      observed: intent && exactValue && !noOp,
      property: probe.property,
      noOp,
      expectedValue,
      observedValue,
      witness: intent
        ? noOp
          ? "paintir-no-op"
          : exactValue
            ? `paintir:${probe.property ?? "rich"}`
            : "paintir-wrong-field-value"
        : "paintir-intent-missing",
    });
  }
  if (expected === "cell-fallback") {
    const exact = exactCellValue(probe, profile, value);
    const approximation = value.layoutApproximations.some(
      (entry) => probe.property === null || entry.property === probe.property,
    );
    const fallback = hasCellFallbackEvidence(probe, value);
    return makeOracle({
      kind: "cell-fallback",
      observed: (approximation || fallback) && exact.observed,
      property: probe.property,
      noOp,
      edge: exact.edge,
      expectedValue: exact.expectedValue,
      observedValue: exact.observedValue,
      witness: !exact.observed
        ? exact.witness
        : approximation
          ? `layout-approximation:${probe.property ?? "unknown"}`
          : fallback
            ? "paint-cell-fallback"
            : "cell-fallback-missing",
    });
  }
  const property = cellPropertyEvidence(probe, profile, value, noOp);
  return makeOracle({
    kind: "cell-ir",
    observed: property.observed,
    property: probe.property,
    noOp,
    edge: property.edge,
    expectedValue: property.expectedValue,
    observedValue: property.observedValue,
    witness: property.witness,
  });
}

function diagnosticOracle(
  probe: TailwindCompatibilityProbe,
  witness: string,
  observed: boolean,
): TailwindCompatibilityOracleEvidence {
  return makeOracle({
    kind: "diagnostic",
    observed,
    property: probe.property,
    noOp: false,
    witness,
  });
}

interface OracleFields {
  readonly kind: TailwindCompatibilityOracleEvidence["kind"];
  readonly observed: boolean;
  readonly property: string | null;
  readonly edge?: TailwindCompatibilityPaddingEdge | null;
  readonly expectedValue?: string | null;
  readonly observedValue?: string | null;
  readonly noOp: boolean;
  readonly witness: string;
}

function makeOracle(fields: OracleFields): TailwindCompatibilityOracleEvidence {
  return {
    kind: fields.kind,
    observed: fields.observed,
    property: fields.property,
    edge: fields.edge ?? null,
    expectedValue: fields.expectedValue ?? null,
    observedValue: fields.observedValue ?? null,
    noOp: fields.noOp,
    witness: fields.witness,
  };
}

function cellPropertyEvidence(
  probe: TailwindCompatibilityProbe,
  profile: TailwindCompatibilityProfile,
  value: SuccessfulStyleCompilation["value"],
  noOp: boolean,
): CellValueEvidence {
  const accepted = value.utilities.includes(probe.token);
  const evidence = exactCellValue(probe, profile, value);
  const observed = accepted && evidence.observed;
  if (!accepted) return { ...evidence, observed: false, witness: "utility-not-retained" };
  if (!evidence.observed) return evidence;
  return {
    observed,
    edge: evidence.edge,
    expectedValue: evidence.expectedValue,
    observedValue: evidence.observedValue,
    witness: noOp ? `explicit-default:${probe.property}` : evidence.witness,
  };
}

interface CellValueEvidence {
  readonly observed: boolean;
  readonly edge: TailwindCompatibilityPaddingEdge | null;
  readonly expectedValue: string | null;
  readonly observedValue: string | null;
  readonly witness: string;
}

function exactCellValue(
  probe: TailwindCompatibilityProbe,
  profile: TailwindCompatibilityProfile,
  value: SuccessfulStyleCompilation["value"],
): CellValueEvidence {
  const expected = expectedCellValue(probe, profile);
  const observedValue = actualCellValue(probe.property, value);
  const richObservedValue = colorProperty(probe.property)
    ? actualRichPaintColor(probe.property, value)
    : observedValue;
  const visible =
    probe.property === null ||
    visibleCellProperty(probe.property, value) ||
    // `not-italic` is visible as the absence of the italic emphasis.
    probe.token === "not-italic" ||
    (probe.property === "overflow" &&
      probe.token === "overflow-visible" &&
      value.utilities.includes(probe.token));
  const observed =
    visible &&
    (expected.expectedValue === null || expected.expectedValue === observedValue) &&
    (expected.expectedValue === null || expected.expectedValue === richObservedValue) &&
    expected.valid;
  return {
    observed,
    edge: expected.edge,
    expectedValue: expected.expectedValue,
    observedValue,
    witness: !expected.valid
      ? `wrong-property:${probe.property ?? "none"}`
      : expected.expectedValue !== null && expected.expectedValue !== observedValue
        ? `wrong-value:${probe.property ?? "none"}`
        : expected.expectedValue !== null && expected.expectedValue !== richObservedValue
          ? `wrong-rich-value:${probe.property ?? "none"}`
          : `cell-ir:${probe.property ?? "utility"}`,
  };
}

function expectedCellValue(
  probe: TailwindCompatibilityProbe,
  profile: TailwindCompatibilityProfile,
): {
  readonly valid: boolean;
  readonly edge: TailwindCompatibilityPaddingEdge | null;
  readonly expectedValue: string | null;
} {
  const property = probe.property;
  if (property === null) return { valid: false, edge: null, expectedValue: null };
  if (property === "background-color" && probe.token === "bg-transparent") {
    return { valid: true, edge: null, expectedValue: "transparent" };
  }
  const body = probe.token.split(":").at(-1) ?? probe.token;
  if (property === "background-color" || property === "border-color" || property === "color") {
    const expectedValue = colorWitnessValue(probe.token, property, profile);
    return {
      valid: expectedValue !== null,
      edge: null,
      expectedValue,
    };
  }
  const mappedValues = MAPPED_CELL_PROPERTY_VALUES[property];
  if (mappedValues !== undefined) {
    const expectedValue = mappedValues[body];
    return expectedValue === undefined
      ? { valid: false, edge: null, expectedValue: null }
      : { valid: true, edge: null, expectedValue };
  }
  const lengthPrefixes: Readonly<Record<string, string>> = {
    width: "w-",
    height: "h-",
    "min-width": "min-w-",
    "min-height": "min-h-",
  };
  const lengthPrefix = lengthPrefixes[property];
  if (lengthPrefix !== undefined) {
    if (!body.startsWith(lengthPrefix)) return { valid: false, edge: null, expectedValue: null };
    if (property.startsWith("min-") && /^\d+$/u.test(body.slice(lengthPrefix.length))) {
      return {
        valid: true,
        edge: null,
        expectedValue: String(Number(body.slice(lengthPrefix.length))),
      };
    }
    const value = parseLength(body.slice(lengthPrefix.length));
    return { valid: value !== null, edge: null, expectedValue: value };
  }
  const padding = paddingExpectation(property, body);
  if (padding !== null) return padding;
  if (property === "gap") {
    const value = body.startsWith("gap-") ? parseSpacing(body.slice(4)) : null;
    return { valid: value !== null, edge: null, expectedValue: value };
  }
  if (property === "overflow") {
    const value = body.startsWith("overflow-") ? body.slice(9) : null;
    return { valid: value !== null, edge: null, expectedValue: value };
  }
  if (property === "text-overflow") {
    return { valid: body === "truncate", edge: null, expectedValue: "true" };
  }
  if (property === "font-style" && body === "not-italic") {
    return { valid: true, edge: null, expectedValue: JSON.stringify([]) };
  }
  if (property === "font-style" || property === "text-decoration") {
    const value = property === "font-style" ? ["italic"] : ["underline"];
    return { valid: body === value[0], edge: null, expectedValue: JSON.stringify(value) };
  }
  if (property === "border-radius") {
    return borderRadiusExpectation(body);
  }
  if (property === "opacity" && body.startsWith("opacity-")) {
    const value = Number(body.slice(8));
    return Number.isFinite(value)
      ? { valid: value >= 0 && value <= 100, edge: null, expectedValue: String(value / 100) }
      : { valid: false, edge: null, expectedValue: null };
  }
  return { valid: false, edge: null, expectedValue: null };
}

function borderRadiusExpectation(body: string) {
  const values: Readonly<Record<string, number>> = {
    rounded: 1,
    none: 0,
    sm: 1,
    "1": 1,
    md: 2,
    lg: 3,
    xl: 4,
    "2xl": 6,
    "3xl": 8,
    full: 8,
  };
  const suffix =
    body === "rounded" ? "rounded" : body.startsWith("rounded-") ? body.slice(8) : null;
  const value = suffix === null ? undefined : values[suffix];
  return value === undefined
    ? { valid: false, edge: null, expectedValue: null }
    : { valid: true, edge: null, expectedValue: String(value) };
}

function semanticWitness(
  activeChanged: boolean,
  stateOnlyInactive: boolean,
  mouseOnlyInactive: boolean,
): string {
  if (!activeChanged) return "semantic-activation-no-op";
  if (!stateOnlyInactive) return "semantic-state-without-mouse-active";
  if (!mouseOnlyInactive) return "semantic-mouse-without-state-active";
  return "semantic:hover-state-and-mouse";
}

function paddingExpectation(
  property: string,
  body: string,
): {
  readonly valid: boolean;
  readonly edge: TailwindCompatibilityPaddingEdge | null;
  readonly expectedValue: string | null;
} | null {
  const prefixes: Readonly<
    Record<
      string,
      { readonly prefix: string; readonly edge: TailwindCompatibilityPaddingEdge | null }
    >
  > = {
    padding: { prefix: "p-", edge: null },
    "padding-inline": { prefix: "px-", edge: "inline" },
    "padding-block": { prefix: "py-", edge: "block" },
    "padding-top": { prefix: "pt-", edge: "top" },
    "padding-right": { prefix: "pr-", edge: "right" },
    "padding-bottom": { prefix: "pb-", edge: "bottom" },
    "padding-left": { prefix: "pl-", edge: "left" },
  };
  const expected = prefixes[property];
  if (expected === undefined) return null;
  if (!body.startsWith(expected.prefix)) {
    return { valid: false, edge: expected.edge, expectedValue: null };
  }
  const value = parseSpacing(body.slice(expected.prefix.length));
  const expectedValue =
    value === null
      ? null
      : expected.edge === "inline" || expected.edge === "block"
        ? JSON.stringify([Number(value), Number(value)])
        : value;
  return { valid: value !== null, edge: expected.edge, expectedValue };
}

function parseSpacing(value: string): string | null {
  if (value === "px") return "1";
  if (/^\d+$/u.test(value)) return value;
  return null;
}

function parseLength(value: string): string | null {
  if (value === "auto") return JSON.stringify({ kind: "auto" });
  if (value === "full" || value === "screen") {
    return JSON.stringify({ kind: "percent", basisPoints: 10_000 });
  }
  if (value === "px") return JSON.stringify({ kind: "cells", value: 1 });
  if (/^\d+$/u.test(value)) return JSON.stringify({ kind: "cells", value: Number(value) });
  const fraction = /^(\d+)\/(\d+)$/u.exec(value);
  if (fraction?.[1] !== undefined && fraction[2] !== undefined) {
    return JSON.stringify({
      kind: "percent",
      basisPoints: Math.round((Number(fraction[1]) / Number(fraction[2])) * 10_000),
    });
  }
  return null;
}

function actualCellValue(
  property: string | null,
  value: SuccessfulStyleCompilation["value"],
): string | null {
  const layout = value.ir.layout;
  switch (property) {
    case null:
      return null;
    case "width":
      return JSON.stringify(layout.width);
    case "height":
      return JSON.stringify(layout.height);
    case "min-width":
      return JSON.stringify(layout.minWidth);
    case "min-height":
      return JSON.stringify(layout.minHeight);
    case "padding":
      return String(layout.padding);
    case "padding-top":
      return String(layout.paddingTop);
    case "padding-right":
      return String(layout.paddingRight);
    case "padding-bottom":
      return String(layout.paddingBottom);
    case "padding-left":
      return String(layout.paddingLeft);
    case "padding-inline":
      return JSON.stringify([layout.paddingLeft, layout.paddingRight]);
    case "padding-block":
      return JSON.stringify([layout.paddingTop, layout.paddingBottom]);
    case "gap":
      return String(layout.gap);
    case "overflow":
      return layout.overflow;
    case "text-overflow":
      return String(value.ir.paint.truncate);
    case "font-style":
    case "text-decoration":
      return JSON.stringify(value.ir.paint.emphasis);
    case "opacity":
      return String(value.ir.paint.opacity);
    case "border-radius":
      return String(value.ir.paint.radius);
    case "border-width":
      return String(value.ir.paint.borderWidth);
    case "text-align":
      return layout.textAlign;
    case "background-color":
      return value.ir.paint.background;
    case "border-color":
      return value.ir.paint.border;
    case "color":
      return value.ir.paint.foreground;
    default:
      return actualMappedCellValue(property, value);
  }
}

function actualMappedCellValue(
  property: string | null,
  value: SuccessfulStyleCompilation["value"],
): string | null {
  switch (property) {
    case null:
      return null;
    case "border-bottom-width":
      return String(value.ir.paint.borderBottomWidth);
    case "border-left-width":
      return String(value.ir.paint.borderLeftWidth);
    case "border-right-width":
      return String(value.ir.paint.borderRightWidth);
    case "border-top-width":
      return String(value.ir.paint.borderTopWidth);
    case "flex-direction":
      return value.ir.layout.direction;
    case "font-weight":
      return JSON.stringify(value.ir.paint.emphasis);
    case "font-family":
      return value.ir.paint.typography.family;
    case "font-size":
      return String(value.ir.paint.typography.size);
    case "flex-basis":
      return JSON.stringify(value.ir.layout.flexBasis ?? null);
    case "box-shadow":
      return JSON.stringify(value.ir.paint.shadow);
    case "align-items":
      return value.ir.layout.align;
    case "justify-content":
      return value.ir.layout.justify;
    default:
      return null;
  }
}

function actualRichPaintColor(
  property: string | null,
  value: SuccessfulStyleCompilation["value"],
): string | null {
  switch (property) {
    case null:
      return null;
    case "background-color":
      return value.ir.paint.background;
    case "border-color":
      return value.ir.paint.border;
    case "color":
      return value.ir.paint.foreground;
    default:
      return null;
  }
}

function colorProperty(property: string | null): boolean {
  return property === "background-color" || property === "border-color" || property === "color";
}

function visibleCellProperty(
  property: string,
  value: SuccessfulStyleCompilation["value"],
): boolean {
  const mappedVisibility = MAPPED_CELL_PROPERTY_VISIBILITY[property];
  if (mappedVisibility !== undefined) return mappedVisibility(value);
  const layout = value.ir.layout;
  switch (property) {
    case "background-color":
      return value.ir.paint.background !== "default";
    case "border-color":
      return value.ir.paint.border !== null;
    case "color":
      return value.ir.paint.foreground !== "default";
    case "font-style":
    case "text-decoration":
      return value.ir.paint.emphasis.length > 0;
    case "text-overflow":
      return value.ir.paint.truncate;
    case "overflow":
      return layout.overflow !== "visible";
    case "border-radius":
      return typeof value.ir.paint.radius === "number";
    case "border-width":
      return (
        value.ir.paint.borderWidthsExplicit &&
        value.ir.paint.borderTopWidth === value.ir.paint.borderWidth &&
        value.ir.paint.borderRightWidth === value.ir.paint.borderWidth &&
        value.ir.paint.borderBottomWidth === value.ir.paint.borderWidth &&
        value.ir.paint.borderLeftWidth === value.ir.paint.borderWidth
      );
    case "text-align":
      return (
        layout.textAlign === "start" || layout.textAlign === "center" || layout.textAlign === "end"
      );
    case "gap":
      return typeof layout.gap === "number";
    case "height":
      return layout.height !== undefined;
    case "min-height":
      return layout.minHeight !== undefined;
    case "width":
      return layout.width !== undefined;
    case "min-width":
      return layout.minWidth !== undefined;
    case "padding":
    case "padding-block":
    case "padding-inline":
    case "padding-top":
    case "padding-right":
    case "padding-bottom":
    case "padding-left":
      return typeof layout.padding === "number";
    default:
      return true;
  }
}

function hasRichPaintIntent(
  probe: TailwindCompatibilityProbe,
  value: SuccessfulStyleCompilation["value"],
): boolean {
  const field = richField(probe.property);
  if (field === "opacity") return value.ir.paint.opacity !== 1;
  if (field === "gradient") return value.ir.paint.gradient !== null;
  if (field === "shadow") return value.ir.paint.shadow !== null;
  if (field === "radius") return value.ir.paint.radius > 0;
  return false;
}

function richField(property: string | null): "gradient" | "shadow" | "radius" | "opacity" | null {
  if (property === "opacity") return "opacity";
  if (property === "border-radius") return "radius";
  if (property?.includes("gradient") || property === "background-image") return "gradient";
  if (property?.includes("shadow")) return "shadow";
  return null;
}

function expectedRichValue(probe: TailwindCompatibilityProbe): string | null {
  if (probe.property === "opacity") {
    const body = probe.token.split(":").at(-1) ?? "";
    const value = Number(body.slice("opacity-".length));
    return Number.isFinite(value) ? String(value / 100) : null;
  }
  if (probe.property === "border-radius") {
    const body = probe.token.split(":").at(-1) ?? "";
    const values: Readonly<Record<string, number>> = {
      rounded: 1,
      lg: 3,
      xl: 4,
      "2xl": 6,
      "3xl": 8,
    };
    const suffix = body === "rounded" ? "rounded" : body.slice("rounded-".length);
    return values[suffix] === undefined ? null : String(values[suffix]);
  }
  return null;
}

function actualRichValue(
  probe: TailwindCompatibilityProbe,
  value: SuccessfulStyleCompilation["value"],
): string | null {
  const field = richField(probe.property);
  if (field === "opacity") return String(value.ir.paint.opacity);
  if (field === "radius") return String(value.ir.paint.radius);
  if (field === "gradient")
    return value.ir.paint.gradient === null ? null : JSON.stringify(value.ir.paint.gradient);
  if (field === "shadow")
    return value.ir.paint.shadow === null ? null : JSON.stringify(value.ir.paint.shadow);
  return null;
}

function hasFallbackEvidence(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const opacity = value.opacity;
  const gradient = value.gradient;
  const shadow = value.shadow;
  return (
    (isRecord(opacity) && opacity.kind === "preblend") ||
    (isRecord(gradient) && gradient.kind !== "none") ||
    (isRecord(shadow) && shadow.kind !== "none") ||
    (typeof value.radius === "number" && value.radius > 0)
  );
}

function hasCellFallbackEvidence(
  probe: TailwindCompatibilityProbe,
  value: SuccessfulStyleCompilation["value"],
): boolean {
  if (
    (probe.property === "width" || probe.property === "height") &&
    value.layoutApproximations.some((entry) => entry.property === probe.property)
  ) {
    return true;
  }
  if (probe.property === "opacity") {
    return value.ir.paint.cellFallback.opacity.kind === "preblend";
  }
  if (probe.property === "border-radius") {
    return value.ir.paint.cellFallback.radius > 0;
  }
  return hasFallbackEvidence(value.ir.paint.cellFallback);
}

function sameObservableOutput(
  left: SuccessfulStyleCompilation["value"],
  right: SuccessfulStyleCompilation["value"],
): boolean {
  return (
    JSON.stringify({
      ir: left.ir,
      style: left.style,
      layoutApproximations: left.layoutApproximations,
    }) ===
    JSON.stringify({
      ir: right.ir,
      style: right.style,
      layoutApproximations: right.layoutApproximations,
    })
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
