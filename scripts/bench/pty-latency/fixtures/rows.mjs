// SYTUI_BENCH_ITEMS list rows, every one of them mounted: what one row costs in memory.
import { createElement as h } from "react";
import { ListBox, ListBoxItem, run } from "@synthryn/sytui";

const rows = Array.from({ length: Number(process.env.SYTUI_BENCH_ITEMS ?? 200) }, (_, index) =>
  h(ListBoxItem, { key: index, id: `r${index}`, textValue: `Item ${index}` }, `Item ${index}`),
);

run(
  h(
    ListBox,
    { "aria-label": "Items", selectionMode: "single", className: "h-full w-full overflow-y-auto" },
    rows,
  ),
);
