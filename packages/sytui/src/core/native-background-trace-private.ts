import type { MutableStyle } from "./style-utilities.ts";

const backgroundTraces = new WeakMap<object, string | null>();

/**
 * Trace value for CSS `background-color: inherit` (and `bg-inherit`): the parent's computed
 * background, resolved by the Rust paint pass. The legacy low-level `inherit` marker, which
 * only preserves a nonopaque underlay, keeps its own `inherit` value.
 */
export const CSS_INHERIT_BACKGROUND = "css-inherit";

/** Record CSS `background-color: inherit`; the fill itself is resolved from the parent at paint. */
export function setStyleCssInheritBackground(target: MutableStyle): void {
  target.paint.background = "default";
  target.backgroundDeclaration = CSS_INHERIT_BACKGROUND;
}

/** Record one existing compiler background write and its effective source value. */
export function setStyleBackground(target: MutableStyle, value: string): void {
  target.paint.background = value;
  target.backgroundDeclaration = value;
}

/** Attach the final pre-materialization background trace to one compilation. */
export function recordNativeBackgroundTrace(
  compilation: object,
  declaration: string | undefined,
): void {
  backgroundTraces.set(compilation, declaration ?? null);
}

/** Return null for traced absence and undefined only when compilation provenance is missing. */
export function nativeBackgroundTraceFor(compilation: object): string | null | undefined {
  return backgroundTraces.has(compilation)
    ? (backgroundTraces.get(compilation) ?? null)
    : undefined;
}
