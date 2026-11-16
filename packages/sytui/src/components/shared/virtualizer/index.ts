/**
 * Windowed rendering for collections of thousands of rows of fixed height, in terminal cells:
 * `ListLayout`/`TableLayout` find the rows near the viewport from the host's scroll offset
 * (`onLayoutChange`, `scrollTo`), and `VirtualRows` renders them in flow between exact `ch` spacers.
 */
export {
  ListLayout,
  MAX_VIRTUAL_ROWS,
  OVERSCAN_PAGES,
  TableLayout,
  VirtualModel,
} from "./layouts.ts";
export type { ListLayoutOptions, VirtualView } from "./layouts.ts";
export {
  VIRTUAL_ROW_LIMIT_EVENT,
  Virtualizer,
  VirtualizerContext,
  VirtualRows,
  scrollable,
  cellHeight,
  spacer,
  useVirtualCollection,
  useVirtualizerContext,
} from "./virtualizer.ts";
export type {
  VirtualCollection,
  VirtualCollectionOptions,
  VirtualRowsProps,
  VirtualScrollProps,
  VirtualizerLayoutClass,
  VirtualizerProps,
} from "./virtualizer.ts";
