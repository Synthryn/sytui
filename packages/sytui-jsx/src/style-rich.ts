import {
  isStyleGradientDirection,
  type AuthorStyle,
  type StyleAttribute,
  type StyleGradient,
  type StyleRichPaintIR,
  type StyleShadow,
} from "@sytui/core";

import { UIStyleInputError, type UIPropValue } from "./types.ts";

export function borderWidthsForNative(paint: StyleRichPaintIR): Readonly<Record<string, number>> {
  if (!paint.borderWidthsExplicit) return {};
  return {
    borderWidth: paint.borderWidth,
    borderTopWidth: paint.borderTopWidth,
    borderRightWidth: paint.borderRightWidth,
    borderBottomWidth: paint.borderBottomWidth,
    borderLeftWidth: paint.borderLeftWidth,
  };
}

export function authorPaint(
  source: Readonly<Record<string, UIPropValue>>,
  label: string,
): NonNullable<AuthorStyle["paint"]> {
  assertKeys(
    source,
    [
      "background",
      "border",
      "borderBottomWidth",
      "borderLeftWidth",
      "borderRightWidth",
      "borderTopWidth",
      "borderWidth",
      "cornerRadii",
      "emphasis",
      "foreground",
      "gradient",
      "opacity",
      "radius",
      "shadow",
      "truncate",
    ],
    `${label} paint`,
  );
  return {
    ...(source.foreground === undefined
      ? {}
      : { foreground: requiredString(source.foreground, `${label} foreground`) }),
    ...(source.background === undefined
      ? {}
      : { background: requiredString(source.background, `${label} background`) }),
    ...(source.emphasis === undefined
      ? {}
      : { emphasis: styleAttributes(source.emphasis, `${label} emphasis`) }),
    ...(source.border === undefined
      ? {}
      : { border: requiredString(source.border, `${label} border`) }),
    ...(source.borderWidth === undefined
      ? {}
      : { borderWidth: requiredNumber(source.borderWidth, `${label} borderWidth`) }),
    ...(source.borderTopWidth === undefined
      ? {}
      : { borderTopWidth: requiredNumber(source.borderTopWidth, `${label} borderTopWidth`) }),
    ...(source.borderRightWidth === undefined
      ? {}
      : { borderRightWidth: requiredNumber(source.borderRightWidth, `${label} borderRightWidth`) }),
    ...(source.borderBottomWidth === undefined
      ? {}
      : {
          borderBottomWidth: requiredNumber(source.borderBottomWidth, `${label} borderBottomWidth`),
        }),
    ...(source.borderLeftWidth === undefined
      ? {}
      : { borderLeftWidth: requiredNumber(source.borderLeftWidth, `${label} borderLeftWidth`) }),
    ...(source.truncate === undefined
      ? {}
      : { truncate: requiredBoolean(source.truncate, `${label} truncate`) }),
    ...(source.radius === undefined
      ? {}
      : { radius: requiredNumber(source.radius, `${label} radius`) }),
    ...(source.cornerRadii === undefined
      ? {}
      : { cornerRadii: authorCornerRadii(source.cornerRadii, `${label} cornerRadii`) }),
    ...(source.gradient === undefined
      ? {}
      : { gradient: authorGradient(source.gradient, `${label} gradient`) }),
    ...(source.shadow === undefined
      ? {}
      : { shadow: authorShadow(source.shadow, `${label} shadow`) }),
    ...(source.opacity === undefined
      ? {}
      : { opacity: requiredOpacity(source.opacity, `${label} opacity`) }),
  };
}

export function authorGradient(value: UIPropValue, label: string): StyleGradient {
  const source = recordValue(value);
  if (source === null) throw styleValueError(label, value, "a bounded gradient object");
  assertKeys(source, ["direction", "shape", "stops"], label);
  if (source.shape !== undefined && source.shape !== "linear" && source.shape !== "radial") {
    throw styleValueError(`${label}.shape`, source.shape, "linear or radial");
  }
  if (source.direction !== undefined && !isStyleGradientDirection(source.direction)) {
    throw styleValueError(
      `${label}.direction`,
      source.direction,
      "`to <side>`, `to <corner>`, or whole degrees such as `45deg`",
    );
  }
  const stops = arrayValue(source.stops);
  if (stops === null || stops.length === 0) {
    throw styleValueError(`${label}.stops`, source.stops, "a non-empty gradient stop array");
  }
  return {
    stops: Object.freeze(
      stops.map((stop, index) => {
        const sourceStop = recordValue(stop);
        if (sourceStop === null) {
          throw styleValueError(`${label}.stops[${index}]`, stop, "a gradient stop object");
        }
        assertKeys(sourceStop, ["color", "position"], `${label}.stops[${index}]`);
        return {
          color: requiredString(sourceStop.color, `${label}.stops[${index}].color`),
          position: requiredNumber(sourceStop.position, `${label}.stops[${index}].position`),
        };
      }),
    ),
    ...(source.direction === undefined ? {} : { direction: source.direction }),
    ...(source.shape === undefined ? {} : { shape: source.shape }),
  };
}

/** Per-corner radius overrides; absent corners keep the shared radius. */
function authorCornerRadii(
  value: UIPropValue,
  label: string,
): Readonly<Partial<Record<(typeof CORNERS)[number], number>>> {
  const source = recordValue(value);
  if (source === null) throw styleValueError(label, value, "a corner radius object");
  assertKeys(source, CORNERS, label);
  return Object.fromEntries(
    CORNERS.filter((corner) => source[corner] !== undefined).map((corner) => [
      corner,
      requiredNumber(source[corner], `${label}.${corner}`),
    ]),
  );
}

const CORNERS = ["topLeft", "topRight", "bottomRight", "bottomLeft"] as const;

export function authorShadow(value: UIPropValue, label: string): StyleShadow {
  const source = recordValue(value);
  if (source === null) throw styleValueError(label, value, "a bounded shadow object");
  assertKeys(source, ["blurRadius", "color", "inset", "offset", "spread"], label);
  if (source.inset !== undefined && typeof source.inset !== "boolean") {
    throw styleValueError(`${label}.inset`, source.inset, "true or false");
  }
  const offset = recordValue(source.offset);
  if (offset === null) throw styleValueError(`${label}.offset`, source.offset, "an x/y object");
  assertKeys(offset, ["x", "y"], `${label}.offset`);
  return {
    blurRadius: requiredNumber(source.blurRadius, `${label}.blurRadius`),
    color: requiredString(source.color, `${label}.color`),
    offset: {
      x: requiredNumber(offset.x, `${label}.offset.x`),
      y: requiredNumber(offset.y, `${label}.offset.y`),
    },
    spread: requiredNumber(source.spread, `${label}.spread`),
    ...(source.inset ? { inset: true } : {}),
  };
}

export function requiredOpacity(value: UIPropValue | undefined, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1 ||
    !Number.isSafeInteger(value * 1_000)
  ) {
    throw styleValueError(label, value, "a number from 0 through 1");
  }
  return value;
}

function recordValue(value: UIPropValue | undefined): Readonly<Record<string, UIPropValue>> | null {
  return value !== undefined && isRecord(value) ? value : null;
}

function arrayValue(value: UIPropValue | undefined): readonly UIPropValue[] | null {
  return Array.isArray(value) ? value : null;
}

function isRecord(value: UIPropValue): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertKeys(
  source: Readonly<Record<string, UIPropValue>>,
  allowed: readonly string[],
  label: string,
): void {
  for (const key of Object.keys(source)) {
    if (allowed.includes(key)) continue;
    throw new UIStyleInputError({
      code: "style-unknown-key",
      path: `${label}.${key}`,
      expected: `one of ${allowed.join(", ")}`,
      received: key,
      remedy: `remove the unknown ${label} property or use a supported style key`,
    });
  }
}

function requiredString(value: UIPropValue | undefined, label: string): string {
  if (typeof value !== "string") throw styleValueError(label, value, "text");
  return value;
}

function requiredBoolean(value: UIPropValue | undefined, label: string): boolean {
  if (typeof value !== "boolean") throw styleValueError(label, value, "boolean");
  return value;
}

function requiredNumber(value: UIPropValue | undefined, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw styleValueError(label, value, "a safe integer");
  }
  return value;
}

function styleAttributes(value: UIPropValue | undefined, label: string): readonly StyleAttribute[] {
  const values = arrayValue(value);
  if (values === null) throw styleValueError(label, value, "a text array");
  return Object.freeze(
    values.map((item, index) => {
      const attribute = requiredString(item, `${label} ${index}`);
      if (
        attribute !== "bold" &&
        attribute !== "dim" &&
        attribute !== "inverse" &&
        attribute !== "italic" &&
        attribute !== "underline"
      ) {
        throw styleValueError(label, attribute, "bold, dim, inverse, italic, or underline");
      }
      return attribute;
    }),
  );
}

function styleValueError(
  path: string,
  value: UIPropValue | undefined,
  expected: string,
): UIStyleInputError {
  return new UIStyleInputError({
    code: "style-invalid-value",
    path,
    expected,
    received: diagnosticValue(value),
    remedy: `replace ${path} with ${expected}`,
  });
}

function diagnosticValue(value: UIPropValue | undefined): string {
  if (value === undefined) return "missing";
  if (typeof value === "string") {
    const normalized = replaceTerminalControls(value);
    return /^[A-Za-z0-9@._:+/-]{1,128}$/u.test(normalized)
      ? normalized
      : `<string:${normalized.length}>`;
  }
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
    return String(value);
  }
  return Array.isArray(value) ? `<array:${value.length}>` : "<object>";
}

function replaceTerminalControls(value: string): string {
  let output = "";
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    output +=
      codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f) ? "�" : value.charAt(index);
  }
  return output;
}
