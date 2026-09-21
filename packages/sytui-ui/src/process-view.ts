import type { UIElement } from "@sytui/jsx";

import type { CatalogueComponent } from "./component-types.ts";
import { withResponsiveColumns } from "./responsive.ts";
import type { ProcessViewProps } from "./process-view-model.ts";
import { renderProcessView } from "./process-view-render.ts";

export {
  MAX_PROCESS_VIEW_LABEL_LENGTH,
  MAX_PROCESS_VIEW_OUTPUT_BYTES,
  MAX_PROCESS_VIEW_OUTPUT_CHUNKS,
  MAX_PROCESS_VIEW_STATUS_LENGTH,
  PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER,
} from "./process-view-validation.ts";
export type {
  ProcessViewOutput,
  ProcessViewPartStyles,
  ProcessViewProps,
  ProcessViewStatus,
} from "./process-view-model.ts";

/** Present one supervised process without creating another lifecycle owner. */
export const ProcessView: CatalogueComponent<ProcessViewProps> = (
  props: ProcessViewProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => ProcessView(resolvedProps));
  }
  return renderProcessView({ ...props, columns: props.columns });
};
