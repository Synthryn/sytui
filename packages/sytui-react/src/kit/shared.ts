import type { UICommonProps } from "@sytui/jsx";
import type { UIPartStyle } from "@sytui/ui";

/** The root surface every kit component restyles through `className` and `style`. */
export interface KitSurfaceProps {
  readonly id?: UICommonProps["id"];
  readonly className?: UICommonProps["className"];
  readonly style?: UICommonProps["style"];
}

/** Named part overrides, the same shape as the native components' `partStyles`. */
export type KitPartStyles<Part extends string> = Readonly<Partial<Record<Part, UIPartStyle>>>;

type Style = NonNullable<UICommonProps["style"]>;

/** Later wins; `layout`, `paint` and `interaction` merge one level deep. */
function mergeStyle(base: Style | undefined, override: Style | undefined): Style | undefined {
  if (base === undefined || override === undefined) return override ?? base;
  return {
    ...base,
    ...override,
    layout: { ...base.layout, ...override.layout },
    paint: { ...base.paint, ...override.paint },
    interaction: { ...base.interaction, ...override.interaction },
  };
}

/**
 * Props for one part: its default utilities, then the caller's `className` for
 * that part. A part's typed `style` beats the surrounding `style`.
 */
export function partProps<Part extends string>(
  partStyles: KitPartStyles<Part> | undefined,
  name: Part,
  defaults: string | undefined,
  style?: UICommonProps["style"],
): { readonly className?: string; readonly style?: UICommonProps["style"] } {
  const override = partStyles?.[name];
  const className = [defaults, override?.className].filter(Boolean).join(" ");
  const merged = mergeStyle(style, override?.style);
  return {
    ...(className === "" ? {} : { className }),
    ...(merged === undefined ? {} : { style: merged }),
  };
}
