import type { UIKey, UISemantics, UIStyle } from "@sytui/jsx";

import { UI_THEME_CLASS_NAMES } from "./theme-model.ts";

/**
 * The dialog recipe for a surface whose parts take focus themselves: the root keeps
 * no focus variant (focus moving into the dialog would repaint it a second time and
 * recolour the tone border), and its title, text and actions stack tight.
 */
export const DIALOG_SURFACE_CLASS_NAME = [
  ...UI_THEME_CLASS_NAMES["ui-dialog"].split(" ").filter((token) => !token.startsWith("focus:")),
  "gap-0",
].join(" ");

export function closedOverlayStyle(): UIStyle {
  return {
    layout: {
      direction: "column",
      width: { kind: "cells", value: 0 },
      height: { kind: "cells", value: 0 },
      gap: 0,
      padding: 0,
      overflow: "clip",
    },
    interaction: { disabled: true, focusable: false, pointerEvents: "none" },
  };
}

export function mergeDialogStyle(style: UIStyle | undefined, narrow: boolean): UIStyle {
  return {
    ...style,
    layout: {
      ...style?.layout,
      direction: "column",
      ...(narrow ? { width: { kind: "percent", basisPoints: 10_000 } } : {}),
    },
    interaction: { ...style?.interaction, focusable: true },
  };
}

export function dialogSemantics(
  source: UISemantics | undefined,
  label: string,
  description: string | undefined,
  invokerId?: UIKey | null,
): UISemantics {
  const relationships = [...(source?.relationships ?? [])];
  if (
    invokerId !== undefined &&
    invokerId !== null &&
    invokerRelationshipGenerated(source, invokerId)
  ) {
    relationships.push(invokerId);
  }
  return Object.freeze({
    role: "dialog",
    name: source?.name ?? label,
    ...(description === undefined && source?.description === undefined
      ? {}
      : { description: description ?? source?.description }),
    ...(source?.value === undefined ? {} : { value: source.value }),
    ...(source?.relationships === undefined && relationships.length === 0
      ? {}
      : { relationships: Object.freeze(relationships) }),
    ...(source?.live === undefined ? {} : { live: source.live }),
    ...(source?.sensitive === undefined ? {} : { sensitive: source.sensitive }),
    ...(source?.state === undefined ? {} : { state: source.state }),
  });
}

export function invokerRelationshipGenerated(
  source: UISemantics | undefined,
  invokerId: UIKey | null | undefined,
): boolean {
  return (
    invokerId !== undefined &&
    invokerId !== null &&
    !(source?.relationships ?? []).some(
      (relationship) => String(relationship) === String(invokerId),
    )
  );
}
