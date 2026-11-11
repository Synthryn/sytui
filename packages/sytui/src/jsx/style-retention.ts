import type { SlicePaintColor } from "./paint-value-slice.ts";
import {
  createStyleCompiler,
  type StyleCompilation,
  type StyleCompiler,
  type StyleEnvironment,
  type StyleState,
  type StyleTheme,
  type MotionAuthoringNativeAdapter,
  type MotionCompilation,
} from "../core/index.ts";
import type { LengthValue } from "../spec/index.ts";

import { compileUIStyleCompilation, type UIElement, type UIPropValue } from "./types.ts";
import {
  createNativeBackgroundIntentResolver,
  type NativeBackgroundIntent,
  type NativeBackgroundIntentResolver,
} from "./native-background-intent.ts";
import { isNativeDefaultStyle } from "./mutation-batching.ts";
import type { SlicePropertyValue } from "./mutation-slice.ts";

/** Native style keys for per-corner radius overrides. */
const CORNER_STYLE_KEYS = [
  ["topLeft", "radiusTopLeft"],
  ["topRight", "radiusTopRight"],
  ["bottomRight", "radiusBottomRight"],
  ["bottomLeft", "radiusBottomLeft"],
] as const;

const DEFAULT_CACHE_ENTRIES = 256;
const MAX_CACHE_ENTRIES = 1_024;
const EMPTY_STYLE: Readonly<Record<string, UIPropValue>> = Object.freeze({});

export interface StyleRetentionOptions {
  readonly theme?: StyleTheme;
  readonly styleEnvironment?: StyleEnvironment;
  readonly maxCacheEntries?: number;
  /** Rust-owned motion admission for transition and bounded animation classes. */
  readonly motionAuthoring?: MotionAuthoringNativeAdapter;
}

/** Preserve resolved terminal identities until native paint projection. */
export class StyleRetention {
  readonly #compiler: StyleCompiler;
  readonly #theme: StyleTheme | undefined;
  readonly #styleEnvironment: StyleEnvironment | undefined;
  readonly #maxCacheEntries: number;
  readonly #resolveNativeBackgroundIntent: NativeBackgroundIntentResolver;
  readonly #cache = new Map<string, ReadonlyMap<string, SlicePropertyValue>>();
  readonly #backgroundIntents = new WeakMap<object, NativeBackgroundIntent | null>();
  readonly #motion = new Map<string, MotionCompilation | null>();

  constructor(options: StyleRetentionOptions = {}) {
    const maxCacheEntries = options.maxCacheEntries ?? DEFAULT_CACHE_ENTRIES;
    if (
      !Number.isSafeInteger(maxCacheEntries) ||
      maxCacheEntries < 1 ||
      maxCacheEntries > MAX_CACHE_ENTRIES
    ) {
      throw new RangeError(`style cache entries must be an integer from 1 to ${MAX_CACHE_ENTRIES}`);
    }
    this.#maxCacheEntries = maxCacheEntries;
    this.#theme = options.theme;
    this.#styleEnvironment = options.styleEnvironment;
    this.#resolveNativeBackgroundIntent = createNativeBackgroundIntentResolver();
    this.#compiler = createStyleCompiler({
      maxCacheEntries,
      ...(options.theme === undefined ? {} : { theme: options.theme }),
      ...(options.motionAuthoring === undefined
        ? {}
        : { motionAuthoring: options.motionAuthoring }),
    });
  }

  get size(): number {
    return this.#cache.size;
  }

  get reducedMotion(): boolean {
    return this.#styleEnvironment?.reducedMotion === true;
  }

  resolutionKey(element: UIElement, state?: StyleState): string {
    return styleCacheKey(
      element.props.style,
      element.props.className,
      this.#theme,
      this.#styleEnvironment,
      state,
    );
  }

  hasCachedResolution(element: UIElement, includeClassName = true): boolean {
    return this.#cache.has(this.cacheKey(element, undefined, includeClassName));
  }

  resolve(
    element: UIElement,
    state?: StyleState,
    includeClassName = true,
  ): ReadonlyMap<string, SlicePropertyValue> {
    const style = element.props.style;
    const className = includeClassName ? element.props.className : undefined;
    const key = this.cacheKey(element, state, includeClassName);
    const cached = this.#cache.get(key);
    if (cached !== undefined) {
      this.#cache.delete(key);
      this.#cache.set(key, cached);
      return cached;
    }

    let compilation: StyleCompilation | undefined;
    try {
      compilation = compileUIStyleCompilation(
        style ?? EMPTY_STYLE,
        this.#compiler,
        this.#styleEnvironment,
        state,
        className,
      );
    } catch (cause: unknown) {
      throw new StyleRetentionError(describeCause(cause));
    }
    if (compilation === undefined) {
      throw new StyleRetentionError("style compilation returned no resolved state");
    }
    const resolved = stylePropertyMap(compilation, style);
    this.#backgroundIntents.set(
      resolved,
      this.#resolveNativeBackgroundIntent(style, compilation) ?? null,
    );
    if (this.#cache.size >= this.#maxCacheEntries) {
      const oldest = this.#cache.keys().next().value;
      if (oldest !== undefined) {
        this.#cache.delete(oldest);
        this.#motion.delete(oldest);
      }
    }
    this.#cache.set(key, resolved);
    this.#motion.set(key, motionArtifact(compilation));
    return resolved;
  }

  /** Return the native motion artifact retained for one resolved style. */
  resolveMotion(
    element: UIElement,
    state?: StyleState,
    includeClassName = true,
  ): MotionCompilation | null {
    const key = this.cacheKey(element, state, includeClassName);
    if (!this.#cache.has(key)) this.resolve(element, state, includeClassName);
    return this.#motion.get(key) ?? null;
  }

  /** Return only values that differ from the native retained-style defaults. */
  resolveForHost(
    element: UIElement,
    state?: StyleState,
    includeClassName = true,
  ): ReadonlyMap<string, SlicePropertyValue> {
    const resolved = this.resolve(element, state, includeClassName);
    const authored = authoredStyleKeys(element, includeClassName);
    const backgroundIntent = this.#backgroundIntents.get(resolved) ?? undefined;
    const compact = new Map<string, SlicePropertyValue>();
    for (const [name, value] of resolved) {
      if (name === "background" && isNativeDefaultStyle(name, value)) {
        if (backgroundIntent === undefined) continue;
        compact.set(name, backgroundIntent === "default" ? value : textValue(backgroundIntent));
        continue;
      }
      if (!isNativeDefaultStyle(name, value) || authored.all || authored.keys.has(name)) {
        compact.set(name, value);
      }
    }
    return compact;
  }

  clear(): void {
    this.#cache.clear();
    this.#motion.clear();
    this.#compiler.clear();
  }

  private cacheKey(
    element: UIElement,
    state: StyleState | undefined,
    includeClassName: boolean,
  ): string {
    return styleCacheKey(
      element.props.style,
      includeClassName ? element.props.className : undefined,
      this.#theme,
      this.#styleEnvironment,
      state,
    );
  }
}

export class StyleRetentionError extends Error {
  constructor(message: string) {
    super(`style retention failed: ${message}`);
    this.name = "StyleRetentionError";
  }
}

interface StyleKeyMemo {
  readonly style: UIPropValue;
  readonly className: UIPropValue | undefined;
  readonly state: StyleState | undefined;
  readonly theme: string;
  readonly environment: string;
  readonly key: string;
}

// One host-identity visit asks for the key of the same element several times in a row; keep the
// last joined key for inputs that cannot have changed since (primitives or memoized immutables).
let lastStyleKey: StyleKeyMemo | undefined;

function isStableInput(value: unknown): boolean {
  return typeof value !== "object" || value === null || IMMUTABLE_KEYS.has(value);
}

function styleCacheKey(
  style: UIPropValue | undefined,
  className: UIPropValue | undefined,
  theme: StyleTheme | undefined,
  environment: StyleEnvironment | undefined,
  state: StyleState | undefined,
): string {
  const styleInput = style ?? EMPTY_STYLE;
  const themePart = dataKey(theme);
  const environmentPart = dataKey(environment);
  const memo = lastStyleKey;
  if (
    memo !== undefined &&
    memo.style === styleInput &&
    memo.className === className &&
    memo.state === state &&
    memo.theme === themePart &&
    memo.environment === environmentPart
  ) {
    return memo.key;
  }
  const key = [
    dataKey(styleInput),
    dataKey(className),
    themePart,
    environmentPart,
    dataKey(state),
  ].join("\u0000");
  lastStyleKey =
    isStableInput(styleInput) && isStableInput(className) && isStableInput(state)
      ? { style: styleInput, className, state, theme: themePart, environment: environmentPart, key }
      : undefined;
  return key;
}

function stylePropertyMap(
  compilation: StyleCompilation,
  sourceStyle: UIPropValue | undefined,
): ReadonlyMap<string, SlicePropertyValue> {
  const styles = new Map<string, SlicePropertyValue>();
  const { layout, interaction, glyphProfile } = compilation.ir;
  const paint = compilation.ir.paint;
  styles.set("direction", textValue(layout.direction));
  styles.set("width", lengthValue(layout.width));
  styles.set("height", lengthValue(layout.height));
  styles.set("gap", integerValue(layout.gap));
  styles.set("padding", integerValue(layout.padding));
  for (const [name, edge] of [
    ["paddingTop", layout.paddingTop],
    ["paddingRight", layout.paddingRight],
    ["paddingBottom", layout.paddingBottom],
    ["paddingLeft", layout.paddingLeft],
  ] as const) {
    // `padding` already carries an edge that matches it; only a differing edge needs its own key.
    if (edge !== layout.padding) styles.set(name, integerValue(edge));
  }
  styles.set("justify", textValue(layout.justify));
  styles.set("align", textValue(layout.align));
  styles.set("textAlign", textValue(layout.textAlign));
  styles.set("overflow", textValue(layout.overflow));
  styles.set("overflowX", textValue(layout.overflowX));
  styles.set("overflowY", textValue(layout.overflowY));
  styles.set("scrollbarWidth", integerValue(layout.scrollbarWidth));
  if (layout.minWidth !== null) styles.set("minWidth", integerValue(layout.minWidth));
  if (layout.minHeight !== null) styles.set("minHeight", integerValue(layout.minHeight));
  if (layout.flexGrow !== null) styles.set("flexGrow", integerValue(layout.flexGrow));
  if (layout.flexShrink !== null) styles.set("flexShrink", integerValue(layout.flexShrink));
  if (layout.flexBasis !== null) styles.set("flexBasis", lengthValue(layout.flexBasis));
  styles.set("foreground", textValue(paint.foreground));
  styles.set("background", textValue(paint.background));
  if (paint.border !== null) styles.set("border", textValue(paint.border));
  if (paint.borderWidthsExplicit || authoredBorderWidth(sourceStyle)) {
    styles.set("borderWidth", integerValue(paint.borderWidth));
    styles.set("borderTopWidth", integerValue(paint.borderTopWidth));
    styles.set("borderRightWidth", integerValue(paint.borderRightWidth));
    styles.set("borderBottomWidth", integerValue(paint.borderBottomWidth));
    styles.set("borderLeftWidth", integerValue(paint.borderLeftWidth));
  }
  styles.set("radius", integerValue(paint.radius));
  for (const [corner, key] of CORNER_STYLE_KEYS) {
    const radius = paint.cornerRadii?.[corner];
    if (radius !== undefined) styles.set(key, integerValue(radius));
  }
  styles.set("opacity", integerValue(Math.round(paint.opacity * 255)));
  if (paint.gradient !== null) styles.set("gradient", gradientValue(paint.gradient));
  if (paint.gradient?.direction !== undefined) {
    styles.set("gradientDirection", textValue(paint.gradient.direction));
  }
  if (paint.gradient?.shape === "radial") styles.set("gradientShape", textValue("radial"));
  if (paint.shadow !== null) styles.set("shadow", shadowValue(paint.shadow));
  if (paint.shadow?.inset === true) styles.set("shadowInset", booleanValue(true));
  styles.set("emphasis", textValue(paint.emphasis.join(" ")));
  styles.set("truncate", booleanValue(paint.truncate));
  const { typography } = paint;
  if (typography.weight !== 400) styles.set("fontWeight", integerValue(typography.weight));
  if (typography.family !== "sans") styles.set("fontFamily", textValue(typography.family));
  if (typography.size !== 1) styles.set("fontSize", integerValue(typography.size));
  styles.set("disabled", booleanValue(interaction.disabled));
  styles.set("focusable", booleanValue(interaction.focusable));
  styles.set("pointerEvents", textValue(interaction.pointerEvents));
  styles.set("glyphProfile", textValue(glyphProfile));
  return styles;
}

function authoredBorderWidth(sourceStyle: UIPropValue | undefined): boolean {
  const source = propertyRecord(sourceStyle);
  const paint = propertyRecord(source?.paint);
  return (
    paint !== null &&
    [
      "borderWidth",
      "borderTopWidth",
      "borderRightWidth",
      "borderBottomWidth",
      "borderLeftWidth",
    ].some((name) => paint[name] !== undefined)
  );
}

const ANSI16_INDEX: Readonly<Record<string, number>> = Object.freeze({
  black: 0,
  red: 1,
  green: 2,
  yellow: 3,
  blue: 4,
  magenta: 5,
  cyan: 6,
  white: 7,
  "bright-black": 8,
  "bright-red": 9,
  "bright-green": 10,
  "bright-yellow": 11,
  "bright-blue": 12,
  "bright-magenta": 13,
  "bright-cyan": 14,
  "bright-white": 15,
});

// Decode the compiler's canonical terminal identities without choosing a palette or color depth.
function resolvedPaintColor(value: string): SlicePaintColor {
  if (value === "default") return Object.freeze({ kind: "default" });
  const named = ANSI16_INDEX[value];
  if (typeof named === "number") return Object.freeze({ kind: "ansi16", index: named });
  if (value.startsWith("ansi256:")) {
    const token = value.slice(8);
    const index = Number(token);
    if (Number.isInteger(index) && index >= 0 && index <= 255 && String(index) === token)
      return Object.freeze({ kind: "ansi256", index });
  }
  if (/^truecolor:[0-9a-f]{6}(?:[0-9a-f]{2})?$/u.test(value))
    return Object.freeze({
      kind: "rgba",
      red: Number.parseInt(value.slice(10, 12), 16),
      green: Number.parseInt(value.slice(12, 14), 16),
      blue: Number.parseInt(value.slice(14, 16), 16),
      alpha: value.length === 18 ? Number.parseInt(value.slice(16, 18), 16) : 255,
    });
  throw new StyleRetentionError("resolved rich color is not a canonical terminal identity");
}

function gradientValue(value: StyleCompilation["ir"]["paint"]["gradient"]): SlicePropertyValue {
  if (value === null) throw new StyleRetentionError("gradient value was unexpectedly absent");
  return Object.freeze({
    kind: "gradient",
    value: Object.freeze({
      stops: Object.freeze(
        value.stops.map((stop) =>
          Object.freeze({ position: stop.position, color: resolvedPaintColor(stop.color) }),
        ),
      ),
    }),
  });
}

function shadowValue(value: StyleCompilation["ir"]["paint"]["shadow"]): SlicePropertyValue {
  if (value === null) throw new StyleRetentionError("shadow value was unexpectedly absent");
  return Object.freeze({
    kind: "shadow",
    value: Object.freeze({
      offset: Object.freeze({ x: value.offset.x, y: value.offset.y }),
      blurRadius: value.blurRadius,
      spread: value.spread,
      color: resolvedPaintColor(value.color),
    }),
  });
}

function lengthValue(value: LengthValue): SlicePropertyValue {
  switch (value.kind) {
    case "auto":
      return textValue("auto");
    case "cells":
      return textValue(`cells:${String(value.value)}`);
    case "percent":
      return textValue(`percent:${String(value.basisPoints)}`);
    case "fraction":
      return textValue(`fraction:${String(value.weight)}`);
  }
}

function booleanValue(value: boolean): SlicePropertyValue {
  return { kind: "bool", value };
}

function integerValue(value: number): SlicePropertyValue {
  if (!Number.isSafeInteger(value)) {
    throw new StyleRetentionError("resolved style integer is outside the safe range");
  }
  return { kind: "integer", value: BigInt(value) };
}

function textValue(value: string): SlicePropertyValue {
  return { kind: "text", value };
}

function authoredStyleKeys(
  element: UIElement,
  includeClassName: boolean,
): {
  readonly all: boolean;
  readonly keys: ReadonlySet<string>;
} {
  const keys = new Set<string>();
  const source = propertyRecord(element.props.style);
  const hasClassName =
    includeClassName && element.props.className !== undefined && element.props.className !== null;
  if (source === null && !hasClassName) {
    return { all: false, keys };
  }
  if (hasClassName || source === null) {
    return { all: true, keys };
  }
  const nestedKeys = (value: UIPropValue | undefined): void => {
    const nested = propertyRecord(value);
    if (nested === null) return;
    for (const name of Object.keys(nested)) keys.add(name);
  };
  nestedKeys(source.layout);
  nestedKeys(source.paint);
  nestedKeys(source.interaction);
  if (source.glyphProfile !== undefined) keys.add("glyphProfile");
  if (
    source.utilities !== undefined ||
    source.recipe !== undefined ||
    source.variant !== undefined ||
    source.conditions !== undefined
  ) {
    return { all: true, keys };
  }
  return { all: false, keys };
}

function propertyRecord(
  value: UIPropValue | undefined,
): Readonly<Record<string, UIPropValue>> | null {
  if (value === undefined || value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return isPropertyRecord(value) ? value : null;
}

function isPropertyRecord(value: UIPropValue): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Serialized keys of style inputs (theme, style, class name, environment, state) whose whole
// object graph is provably immutable: frozen, plain data, no accessors. Authored props are
// normalized into such data, so warm renders reuse the key instead of re-serializing the same
// input for every node. Anything else is serialized on every call, so a mutable or hostile input
// can never serve a stale key.
const IMMUTABLE_KEYS = new WeakMap<object, string>();

function dataKey(value: unknown): string {
  if (typeof value !== "object" || value === null) return stableStringify(value);
  const known = IMMUTABLE_KEYS.get(value);
  if (known !== undefined) return known;
  const key = stableStringify(value);
  if (isImmutableData(value, new Set<object>())) IMMUTABLE_KEYS.set(value, key);
  return key;
}

function isImmutableData(value: unknown, visited: Set<object>): boolean {
  if (typeof value !== "object" || value === null) return typeof value !== "function";
  if (visited.has(value)) return true;
  if (!Object.isFrozen(value) || ArrayBuffer.isView(value)) return false;
  const prototype: unknown = Reflect.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null && prototype !== Array.prototype) {
    return false;
  }
  visited.add(value);
  return Object.keys(value).every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return (
      descriptor !== undefined &&
      descriptor.get === undefined &&
      descriptor.set === undefined &&
      isImmutableData(descriptor.value, visited)
    );
  });
}

function stableStringify(value: unknown, active = new Set<object>()): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "undefined":
      return "undefined";
    case "boolean":
      return value ? "boolean:true" : "boolean:false";
    case "bigint":
      return `bigint:${value.toString(10)}`;
    case "number":
      return `number:${String(value)}`;
    case "string":
      return `string:${JSON.stringify(value)}`;
    case "object": {
      if (active.has(value)) throw new StyleRetentionError("style inputs must not be cyclic");
      active.add(value);
      const result = Array.isArray(value)
        ? `[${value.map((item) => stableStringify(item, active)).join(",")}]`
        : `{${Object.entries(value)
            .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
            .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item, active)}`)
            .join(",")}}`;
      active.delete(value);
      return result;
    }
    case "function":
    case "symbol":
      throw new StyleRetentionError("style inputs must contain terminal-safe values");
    default:
      throw new StyleRetentionError("style inputs must contain terminal-safe values");
  }
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? cause.message : "style compiler rejected the authoring value";
}

function motionArtifact(compilation: StyleCompilation): MotionCompilation | null {
  const value: unknown = Reflect.get(compilation, "motion");
  return isMotionCompilation(value) ? value : null;
}

function isMotionCompilation(value: unknown): value is MotionCompilation {
  if (value === null || typeof value !== "object") return false;
  return (
    "policy" in value &&
    (value.policy === "full" || value.policy === "reduced" || value.policy === "disabled") &&
    "transitions" in value &&
    Array.isArray(value.transitions) &&
    "keyframes" in value &&
    Array.isArray(value.keyframes) &&
    "animations" in value &&
    Array.isArray(value.animations) &&
    "diagnostics" in value &&
    Array.isArray(value.diagnostics)
  );
}
