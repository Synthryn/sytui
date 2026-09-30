import type { MutableStyle } from "./style-utilities.ts";

const backgroundTraces = new WeakMap<object, string | null>();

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
