// 10,000-row ListBox below a Virtualizer (design C6 2.5): the keys the bench sends move the
// focused row, the ListBox mounts about three viewports of rows and spaces out the rest.
import { createElement as h } from "react";
import { ListBox, ListBoxItem, Virtualizer, run } from "@synthryn/sytui";

const ROWS = 10_000;
const items = Array.from({ length: ROWS }, (_, index) => ({
  id: `r${index}`,
  name: `Item ${index}`,
}));
const renderItem = (item) => h(ListBoxItem, { id: item.id }, item.name);

run(
  h(
    Virtualizer,
    null,
    h(ListBox, {
      "aria-label": "Items",
      autoFocus: "first",
      selectionMode: "single",
      items,
      children: renderItem,
      className: "h-full w-full",
    }),
  ),
);
