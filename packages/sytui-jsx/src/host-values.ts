import { HostIdentityError } from "./host-identity.ts";
import type { SlicePropertyValue } from "./mutation-slice.ts";
import type { UIElement, UIPropValue } from "./types.ts";

const MIN_I64 = -(1n << 63n);
const MAX_I64 = (1n << 63n) - 1n;
const RESERVED_PROP_NAMES = new Set([
  "bindings",
  "children",
  "className",
  "documentGeneration",
  "documentLineEnd",
  "documentLineStart",
  "documentRevision",
  "documentTotalLines",
  "documentViewport",
  "id",
  "lifecycleMotion",
  "responsive",
  "semantics",
  "selection",
  "style",
  "viewport",
]);
const STYLE_LAYOUT_KEYS = new Set([
  "align",
  "direction",
  "gap",
  "height",
  "justify",
  "minHeight",
  "minWidth",
  "overflow",
  "overflowX",
  "overflowY",
  "padding",
  "paddingBottom",
  "paddingLeft",
  "paddingRight",
  "paddingTop",
  "scrollbarWidth",
  "textAlign",
  "width",
]);
const LAYOUT_ENUM_VALUES: Readonly<Record<string, readonly string[]>> = {
  align: ["start", "center", "end", "stretch"],
  direction: ["column", "row"],
  justify: ["start", "center", "end", "space-between", "space-around", "space-evenly"],
  overflow: ["clip", "hidden", "scroll", "visible"],
  overflowX: ["clip", "hidden", "scroll", "visible"],
  overflowY: ["clip", "hidden", "scroll", "visible"],
  textAlign: ["start", "center", "end"],
};
const STYLE_PAINT_KEYS = new Set([
  "background",
  "border",
  "borderBottomWidth",
  "borderLeftWidth",
  "borderRightWidth",
  "borderTopWidth",
  "borderWidth",
  "emphasis",
  "foreground",
  "truncate",
]);
const STYLE_INTERACTION_KEYS = new Set(["disabled", "focusable", "pointerEvents"]);

export function hostPropertiesFor(element: UIElement): ReadonlyMap<string, SlicePropertyValue> {
  const properties = new Map<string, SlicePropertyValue>();
  for (const [name, value] of Object.entries(element.props)) {
    if (
      RESERVED_PROP_NAMES.has(name) ||
      (element.kind === "custom-paint" && (name === "reference" || name === "forceCell")) ||
      ((element.kind === "text" || element.kind === "input") && name === "text")
    )
      continue;
    if (name.length === 0) {
      throw new HostIdentityError("host-identity-invalid", "host property names must not be empty");
    }
    const property = scalarPropertyValue(value, `property ${name}`);
    if (property !== null) properties.set(name, property);
  }
  if (element.kind === "input") appendInputSemanticProperties(properties, element.props.semantics);
  return properties;
}

function appendInputSemanticProperties(
  properties: Map<string, SlicePropertyValue>,
  value: UIPropValue | undefined,
): void {
  if (value === undefined) return;
  const semantics = recordValue(value);
  if (semantics === null) return;

  // Native snapshots consume scalar semantic properties rather than the authored object.
  appendSemanticTextProperty(properties, semantics, "role", "semanticRole");
  appendSemanticTextProperty(properties, semantics, "name", "semanticName");
  appendSemanticTextProperty(properties, semantics, "description", "semanticDescription");

  const sensitive = semantics.sensitive;
  if (typeof sensitive === "boolean") {
    properties.set("semanticSensitive", { kind: "bool", value: sensitive });
  }
  // Keep sensitive semantic values out of native properties, not just snapshots.
  if (sensitive !== true) {
    appendSemanticTextProperty(properties, semantics, "value", "semanticValue");
  }

  const state = recordValue(semantics.state ?? null);
  if (state === null) return;
  for (const [sourceName, propertyName] of [
    ["checked", "semanticChecked"],
    ["disabled", "semanticDisabled"],
    ["expanded", "semanticExpanded"],
    ["selected", "semanticSelected"],
  ] as const) {
    const stateValue = state[sourceName];
    if (typeof stateValue === "boolean") {
      properties.set(propertyName, { kind: "bool", value: stateValue });
    }
  }
}

function appendSemanticTextProperty(
  properties: Map<string, SlicePropertyValue>,
  semantics: Readonly<Record<string, UIPropValue>>,
  sourceName: string,
  propertyName: string,
): void {
  const value = semantics[sourceName];
  if (typeof value === "string") properties.set(propertyName, { kind: "text", value });
}

function scalarPropertyValue(value: UIPropValue, label: string): SlicePropertyValue | null {
  if (value === null) return null;
  if (value instanceof Uint8Array) return { kind: "bytes", value };
  if (typeof value === "boolean") return { kind: "bool", value };
  if (typeof value === "string") return { kind: "text", value };
  if (typeof value === "bigint") return integerPropertyValue(value, label);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new HostIdentityError("host-identity-invalid", `${label} must be a safe integer`);
    }
    return integerPropertyValue(BigInt(value), label);
  }
  throw new HostIdentityError(
    "host-identity-invalid",
    `${label} must be null, boolean, integer, text, or bytes`,
  );
}

function integerPropertyValue(value: bigint, label: string): SlicePropertyValue {
  if (value < MIN_I64 || value > MAX_I64) {
    throw new HostIdentityError(
      "host-identity-invalid",
      `${label} is outside the signed 64-bit range`,
    );
  }
  return { kind: "integer", value };
}

export function hostStylesFor(element: UIElement): ReadonlyMap<string, SlicePropertyValue> {
  const styles = new Map<string, SlicePropertyValue>();
  const raw = element.props.style;
  if (raw === undefined || raw === null) return styles;
  const source = recordValue(raw);
  if (source === null) {
    throw new HostIdentityError("host-identity-invalid", "style must be a bounded object");
  }

  const layout = optionalRecord(source.layout, "style.layout");
  if (layout !== null) {
    for (const [name, value] of Object.entries(layout)) {
      if (!STYLE_LAYOUT_KEYS.has(name)) {
        throw new HostIdentityError("host-identity-invalid", `style.layout key ${name} is unknown`);
      }
      appendLayoutStyle(styles, name, value);
    }
  }

  const paint = optionalRecord(source.paint, "style.paint");
  if (paint !== null) {
    for (const [name, value] of Object.entries(paint)) {
      if (!STYLE_PAINT_KEYS.has(name)) {
        throw new HostIdentityError("host-identity-invalid", `style.paint key ${name} is unknown`);
      }
      appendPaintStyle(styles, name, value);
    }
  }

  const interaction = optionalRecord(source.interaction, "style.interaction");
  if (interaction !== null) {
    for (const [name, value] of Object.entries(interaction)) {
      // Pointer focus is host focus policy, carried by interaction targets, not native style.
      if (name === "pointerFocus") continue;
      if (!STYLE_INTERACTION_KEYS.has(name)) {
        throw new HostIdentityError(
          "host-identity-invalid",
          `style.interaction key ${name} is unknown`,
        );
      }
      appendInteractionStyle(styles, name, value);
    }
  }
  if (source.glyphProfile !== undefined && source.glyphProfile !== null) {
    styles.set("glyphProfile", textStyleValue(source.glyphProfile, "style.glyphProfile"));
  }
  return styles;
}

function appendLayoutStyle(
  styles: Map<string, SlicePropertyValue>,
  name: string,
  value: UIPropValue,
): void {
  if (value === null) return;
  if (name === "width" || name === "height") {
    const length = lengthStyleValue(value, `style.layout.${name}`);
    if (length !== null) styles.set(name, length);
    return;
  }
  const enumValues = LAYOUT_ENUM_VALUES[name];
  if (enumValues !== undefined) {
    styles.set(name, enumStyleValue(value, `style.layout.${name}`, enumValues));
    return;
  }
  styles.set(name, integerStyleValue(value, `style.layout.${name}`));
}

function appendPaintStyle(
  styles: Map<string, SlicePropertyValue>,
  name: string,
  value: UIPropValue,
): void {
  if (value === null) return;
  if (name === "truncate") {
    if (typeof value !== "boolean") {
      throw new HostIdentityError("host-identity-invalid", "style.paint.truncate must be boolean");
    }
    styles.set(name, { kind: "bool", value });
    return;
  }
  if (name === "emphasis") {
    if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
      throw new HostIdentityError(
        "host-identity-invalid",
        "style.paint.emphasis must be a text array",
      );
    }
    styles.set(name, { kind: "text", value: value.join(" ") });
    return;
  }
  if (
    name === "borderWidth" ||
    name === "borderTopWidth" ||
    name === "borderRightWidth" ||
    name === "borderBottomWidth" ||
    name === "borderLeftWidth"
  ) {
    styles.set(name, integerStyleValue(value, `style.paint.${name}`));
    return;
  }
  styles.set(name, textStyleValue(value, `style.paint.${name}`));
}

function appendInteractionStyle(
  styles: Map<string, SlicePropertyValue>,
  name: string,
  value: UIPropValue,
): void {
  if (value === null) return;
  if (name === "pointerEvents") {
    styles.set(name, textStyleValue(value, `style.interaction.${name}`));
    return;
  }
  if (typeof value !== "boolean") {
    throw new HostIdentityError(
      "host-identity-invalid",
      `style.interaction.${name} must be boolean`,
    );
  }
  styles.set(name, { kind: "bool", value });
}

function lengthStyleValue(value: UIPropValue, label: string): SlicePropertyValue | null {
  const source = optionalRecord(value, label);
  if (source === null) {
    throw new HostIdentityError(
      "host-identity-invalid",
      `${label} must be a bounded length object`,
    );
  }
  const kind = source.kind;
  if (kind === undefined || kind === null || typeof kind !== "string") {
    throw new HostIdentityError("host-identity-invalid", `${label}.kind must be text`);
  }
  if (kind === "auto") return { kind: "text", value: "auto" };
  if (kind === "cells") return lengthToken(source.value, "cells", label);
  if (kind === "percent") return lengthToken(source.basisPoints, "percent", label);
  if (kind === "fraction") return lengthToken(source.weight, "fraction", label);
  throw new HostIdentityError("host-identity-invalid", `${label}.kind is unknown`);
}

function lengthToken(
  value: UIPropValue | undefined,
  kind: string,
  label: string,
): SlicePropertyValue {
  const integer = integerValue(value, `${label}.${kind}`);
  return { kind: "text", value: `${kind}:${integer.toString(10)}` };
}

function integerStyleValue(value: UIPropValue, label: string): SlicePropertyValue {
  return integerPropertyValue(integerValue(value, label), label);
}

function integerValue(value: UIPropValue | undefined, label: string): bigint {
  if (typeof value === "bigint") {
    if (value < MIN_I64 || value > MAX_I64) {
      throw new HostIdentityError(
        "host-identity-invalid",
        `${label} is outside the signed 64-bit range`,
      );
    }
    return value;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new HostIdentityError("host-identity-invalid", `${label} must be a safe integer`);
  }
  return BigInt(value);
}

function textStyleValue(value: UIPropValue, label: string): SlicePropertyValue {
  if (typeof value !== "string") {
    throw new HostIdentityError("host-identity-invalid", `${label} must be text`);
  }
  return { kind: "text", value };
}

function enumStyleValue(
  value: UIPropValue,
  label: string,
  allowed: readonly string[],
): SlicePropertyValue {
  const text = textStyleValue(value, label);
  if (text.kind !== "text" || !allowed.includes(text.value)) {
    throw new HostIdentityError("host-identity-invalid", `${label} has an unknown value`);
  }
  return text;
}

function optionalRecord(
  value: UIPropValue | undefined,
  label: string,
): Readonly<Record<string, UIPropValue>> | null {
  if (value === undefined || value === null) return null;
  const record = recordValue(value);
  if (record === null) {
    throw new HostIdentityError("host-identity-invalid", `${label} must be a bounded object`);
  }
  return record;
}

function recordValue(value: UIPropValue): Readonly<Record<string, UIPropValue>> | null {
  return isPropertyRecord(value) ? value : null;
}

function isPropertyRecord(value: UIPropValue): value is Readonly<Record<string, UIPropValue>> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Uint8Array)
  );
}
