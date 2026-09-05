import type { UIKey, UISemantics, UIStyle } from "@sytui/jsx";

import {
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withDisabled,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import type { MenuPartStyles, MenuProps } from "./component-types.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";

export function menuSurfaceClassName(
  rootStyle: MenuProps["style"],
  sourceClassName: MenuProps["className"],
  partStyles: MenuPartStyles | undefined,
): MenuProps["className"] {
  return mergeUIClassName(
    mergeUIClassName(
      rootStyle?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-menu"] : undefined,
      sourceClassName,
    ),
    partStyles?.root?.className,
  );
}

export function menuSurfaceStyle(
  rootStyle: MenuProps["style"],
  partStyles: MenuPartStyles | undefined,
  columns: number,
  disabled: boolean,
): UIStyle {
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  return mergeInteraction(
    mergeUIStyle(
      mergeLayout(rootStyle, {
        direction: "column",
        overflow: "clip",
        ...(narrow && rootStyle?.layout?.width === undefined
          ? { width: { kind: "percent", basisPoints: 10_000 } }
          : {}),
      }),
      partStyles?.root?.style,
    ),
    { disabled, focusable: false },
  );
}

export function menuSurfaceSemantics(
  source: MenuProps["semantics"],
  loading: boolean,
  activeLabel: string | undefined,
  emptyLabel: string,
  disabled: boolean,
  relationships: readonly UIKey[],
  role: NonNullable<MenuProps["role"]>,
  label: string,
): UISemantics {
  return withRole(
    withRelationships(
      withDisabled(
        {
          ...source,
          value: source?.value ?? (loading ? "loading..." : (activeLabel ?? emptyLabel)),
          ...(loading && source?.description === undefined
            ? { description: "menu items are loading" }
            : {}),
        },
        disabled,
      ),
      loading ? [] : relationships,
    ),
    role,
    label,
  );
}
