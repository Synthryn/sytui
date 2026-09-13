import { createViewportElement, type UIElement } from "@sytui/jsx";
import { cells, fraction, withRole } from "./component-helpers.ts";
import type { CatalogueComponent, CenteredStageProps } from "./component-types.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { Box, Spacer } from "./layout-primitives.ts";
import { Stack } from "./layout.ts";

const DEFAULT_CENTERED_STAGE_MAX_WIDTH = 80;

/** Center content to a bounded width while keeping narrow terminals full-width. */
export const CenteredStage: CatalogueComponent<CenteredStageProps> = (
  props: CenteredStageProps,
): UIElement => {
  const {
    children,
    id,
    label = "centered stage",
    maxWidth = DEFAULT_CENTERED_STAGE_MAX_WIDTH,
    semantics: sourceSemantics,
    ...rest
  } = props;
  const safeMaxWidth = boundedColumns(maxWidth);

  const render = (columns: number): UIElement =>
    Stack({
      ...rest,
      children: [
        Spacer({ style: { layout: { width: fraction(1) } } }),
        Box({
          children,
          style: { layout: { width: cells(Math.min(safeMaxWidth, boundedColumns(columns))) } },
        }),
        Spacer({ style: { layout: { width: fraction(1) } } }),
      ],
      id,
      label,
      semantics: withRole(sourceSemantics, "region", label),
      direction: "row",
    });

  const fallback = render(DEFAULT_CENTERED_STAGE_MAX_WIDTH);
  return createViewportElement(
    ({ viewport }) => render(viewport.columns),
    undefined,
    fallback.key,
    fallback,
  );
};
