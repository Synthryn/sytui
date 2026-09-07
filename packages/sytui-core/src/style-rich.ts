import {
  type StyleGradient,
  type StyleOpacityCellFallback,
  type StylePaintCellFallback,
  type StyleShadow,
  type StyleShadowCellFallback,
} from "@sytui/spec";

import { invalid } from "./style-validation.ts";

export function cellFallbackForPaint(
  paint: Readonly<{
    readonly foreground: string;
    readonly background: string;
    readonly border: string | null;
    readonly radius: number;
    readonly gradient: StyleGradient | null;
    readonly shadow: StyleShadow | null;
    readonly opacity: number;
  }>,
): StylePaintCellFallback {
  const gradient =
    paint.gradient === null
      ? Object.freeze({ kind: "none" as const })
      : Object.freeze({ kind: "solid" as const, color: paint.background });
  const shadow: StyleShadowCellFallback =
    paint.shadow === null
      ? Object.freeze({ kind: "none" as const })
      : paint.shadow.blurRadius === 0 && paint.shadow.spread === 0
        ? Object.freeze({
            kind: "hard" as const,
            offset: Object.freeze({ ...paint.shadow.offset }),
            color: paint.shadow.color,
          })
        : Object.freeze({ kind: "none" as const });
  const alpha = Math.round(paint.opacity * 255);
  const opacity: StyleOpacityCellFallback =
    alpha === 255
      ? Object.freeze({ kind: "opaque" as const })
      : Object.freeze({ kind: "preblend" as const, value: alpha });
  return Object.freeze({
    foreground: paint.foreground,
    background: paint.background,
    border: paint.border,
    radius: paint.radius,
    gradient,
    shadow,
    opacity,
  });
}

export function cloneGradient(value: StyleGradient): StyleGradient {
  return Object.freeze({
    stops: Object.freeze(value.stops.map((stop) => Object.freeze({ ...stop }))),
  });
}

export function cloneShadow(value: StyleShadow): StyleShadow {
  return Object.freeze({
    offset: Object.freeze({ ...value.offset }),
    blurRadius: value.blurRadius,
    spread: value.spread,
    color: value.color,
  });
}

export function boundedOpacityPercent(value: string): number {
  if (!/^\d+$/u.test(value)) invalid("an opacity utility percentage from 0 through 100", value);
  const percent = Number(value);
  if (!Number.isSafeInteger(percent) || percent > 100) {
    invalid("an opacity utility percentage from 0 through 100", value);
  }
  return percent / 100;
}
