import { compileStyle, type StyleCompileInput } from "@sytui/core";

import type {
  TailwindCompatibilityOracleEvidence,
  TailwindCompatibilityProbe,
  TailwindCompatibilityProfile,
  TailwindCompatibilityRoute,
} from "./tailwind-compatibility.ts";

type SuccessfulStyleCompilation = Extract<ReturnType<typeof compileStyle>, { readonly ok: true }>;

export type TailwindCompatibilityStyleInputFactory = (
  profile: TailwindCompatibilityProfile,
  probe: TailwindCompatibilityProbe,
  semanticActive?: boolean,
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
    const inactive = compileStyle(styleInputFor(profile, probe, false));
    if (!inactive.ok) return diagnosticOracle(probe, `inactive:${inactive.error.code}`, false);
    const noOp = sameObservableOutput(value, inactive.value);
    return {
      kind: "semantic",
      observed: !noOp,
      property: probe.property,
      noOp,
      witness: noOp ? "semantic-activation-no-op" : `semantic:${probe.namespace ?? probe.token}`,
    };
  }
  const baseline = compileStyle({ ...styleInputFor(profile, probe, false), utilities: undefined });
  const noOp = baseline.ok && sameObservableOutput(value, baseline.value);
  if (expected === "paintir") {
    const intent = hasRichPaintIntent(probe, value);
    return {
      kind: "paintir",
      observed: intent && !noOp,
      property: probe.property,
      noOp,
      witness: intent
        ? noOp
          ? "paintir-no-op"
          : `paintir:${probe.property ?? "rich"}`
        : "paintir-intent-missing",
    };
  }
  if (expected === "cell-fallback") {
    const approximation = value.layoutApproximations.some(
      (entry) => probe.property === null || entry.property === probe.property,
    );
    const fallback = hasFallbackEvidence(value.richPaint.cellFallback);
    return {
      kind: "cell-fallback",
      observed: (approximation || fallback) && !noOp,
      property: probe.property,
      noOp,
      witness: approximation
        ? `layout-approximation:${probe.property ?? "unknown"}`
        : fallback
          ? "paint-cell-fallback"
          : "cell-fallback-missing",
    };
  }
  const property = cellPropertyEvidence(probe, value, noOp);
  return {
    kind: "cell-ir",
    observed: property.observed,
    property: probe.property,
    noOp,
    witness: property.witness,
  };
}

function diagnosticOracle(
  probe: TailwindCompatibilityProbe,
  witness: string,
  observed: boolean,
): TailwindCompatibilityOracleEvidence {
  return { kind: "diagnostic", observed, property: probe.property, noOp: false, witness };
}

function cellPropertyEvidence(
  probe: TailwindCompatibilityProbe,
  value: SuccessfulStyleCompilation["value"],
  noOp: boolean,
): { readonly observed: boolean; readonly witness: string } {
  const accepted = value.utilities.includes(probe.token);
  const property = probe.property;
  const visible = property === null || visibleCellProperty(property, value);
  const explicitDefault = property !== null && isExplicitDefaultToken(property, probe.token);
  const observed = accepted && visible && (!noOp || explicitDefault);
  if (!accepted) return { observed: false, witness: "utility-not-retained" };
  if (!visible) return { observed: false, witness: `wrong-property:${property ?? "none"}` };
  if (noOp && !explicitDefault) return { observed: false, witness: "cell-ir-no-op" };
  return {
    observed,
    witness: noOp ? `explicit-default:${property}` : `cell-ir:${property ?? "utility"}`,
  };
}

function visibleCellProperty(
  property: string,
  value: SuccessfulStyleCompilation["value"],
): boolean {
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

function isExplicitDefaultToken(property: string, token: string): boolean {
  const body = token.split(":").at(-1) ?? token;
  return (
    (property === "gap" && body === "gap-0") ||
    (property === "height" && body === "h-auto") ||
    (property === "width" && body === "w-auto") ||
    (property === "opacity" && body === "opacity-100") ||
    (property === "min-height" && body === "min-h-0") ||
    (property === "min-width" && body === "min-w-0") ||
    (property === "padding" && body === "p-0") ||
    (property === "padding-top" && body === "pt-0") ||
    (property === "padding-right" && body === "pr-0") ||
    (property === "padding-bottom" && body === "pb-0") ||
    (property === "padding-left" && body === "pl-0") ||
    (property === "padding-inline" && body === "px-0") ||
    (property === "padding-block" && body === "py-0") ||
    (property === "overflow" && body === "overflow-visible")
  );
}

function hasRichPaintIntent(
  probe: TailwindCompatibilityProbe,
  value: SuccessfulStyleCompilation["value"],
): boolean {
  if (probe.property === "opacity") return value.richPaint.opacity !== 1;
  return (
    value.richPaint.gradient !== null ||
    value.richPaint.shadow !== null ||
    value.richPaint.radius > 0 ||
    value.richPaint.opacity !== 1
  );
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

function sameObservableOutput(
  left: SuccessfulStyleCompilation["value"],
  right: SuccessfulStyleCompilation["value"],
): boolean {
  return (
    JSON.stringify({
      ir: left.ir,
      richPaint: left.richPaint,
      style: left.style,
      layoutApproximations: left.layoutApproximations,
      appliedVariants: left.appliedVariants,
    }) ===
    JSON.stringify({
      ir: right.ir,
      richPaint: right.richPaint,
      style: right.style,
      layoutApproximations: right.layoutApproximations,
      appliedVariants: right.appliedVariants,
    })
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
