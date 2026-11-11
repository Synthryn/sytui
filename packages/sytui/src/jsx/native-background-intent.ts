import { type StyleCompilation } from "../core/index.ts";
import {
  CSS_INHERIT_BACKGROUND,
  nativeBackgroundTraceFor,
} from "../core/native-background-trace-private.ts";

import { UIStyleInputError } from "./types-style.ts";
import type { UIPropValue } from "./types.ts";

function recordValue(value: UIPropValue | undefined): Readonly<Record<string, UIPropValue>> | null {
  return value !== undefined && isRecord(value) ? value : null;
}

function isRecord(value: UIPropValue): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `inherit` and `transparent` are the legacy low-level markers; `css-inherit` is CSS
 * `background-color: inherit`, resolved against the parent's computed background at paint.
 */
export type NativeBackgroundIntent = "default" | "inherit" | "transparent" | "css-inherit";
export type NativeBackgroundIntentResolver = (
  sourceStyle: UIPropValue | undefined,
  compilation: StyleCompilation,
) => NativeBackgroundIntent | undefined;

/** Preserve the compiler's effective background write before profile defaults materialize. */
export function createNativeBackgroundIntentResolver(): NativeBackgroundIntentResolver {
  return (sourceStyle, compilation) => {
    const style = recordValue(sourceStyle);
    const paint = recordValue(style?.paint);
    const inlineBackground = typeof paint?.background === "string" ? paint.background : null;
    const resolvedBackground = compilation.style.paint.background;
    const trace = nativeBackgroundTraceFor(compilation);
    if (trace === undefined) {
      if (inlineBackground !== null) return authorValueIntent(inlineBackground, resolvedBackground);
      if (resolvedBackground !== "default") return undefined;
      throw new UIStyleInputError({
        code: "style-compilation-failed",
        path: "style background",
        expected: "background provenance from the bundled core StyleCompiler",
        received: "a foreign or cloned style compilation",
        remedy:
          "compile through the bundled core StyleCompiler or provide explicit style.paint.background",
      });
    }
    if (trace === null) return undefined;
    return authorValueIntent(trace, resolvedBackground);
  };
}

function authorValueIntent(
  value: string,
  resolvedBackground: string,
): NativeBackgroundIntent | undefined {
  if (value === "inherit" || value === "transparent" || value === CSS_INHERIT_BACKGROUND) {
    return value;
  }
  return resolvedBackground === "default" ? "default" : undefined;
}
