import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Header } from "../shared/collections/index.ts";
import { ListBox } from "./list-box.ts";
import { ListBoxItem } from "./list-box-item.ts";
import { ListBoxSection } from "./list-box-section.ts";

// #region demo
const Demo = () =>
  createElement(
    ListBox,
    { "aria-label": "Menu", selectionMode: "single" },
    createElement(
      ListBoxSection,
      { id: "fruit" },
      createElement(Header, null, "Fruit"),
      createElement(ListBoxItem, { id: "apple" }, "Apple"),
      createElement(ListBoxItem, { id: "pear" }, "Pear"),
    ),
    createElement(
      ListBoxSection,
      { id: "veg" },
      createElement(Header, null, "Vegetables"),
      createElement(ListBoxItem, { id: "leek" }, "Leek"),
    ),
  );
// #endregion

export default {
  name: "ListBoxSection",
  slug: "list-box-section",
  group: "Selection",
  description:
    "A titled group of ListBox options. A Header child names it; keyboard navigation crosses sections.",
  Demo,
  props: [
    { name: "id", type: "Key", description: "The section's key; unique in the list." },
    { name: "aria-label", type: "string", description: "Names the group when it has no Header." },
    {
      name: "items",
      type: "Iterable<T>",
      description: "The objects `children` renders as items, when `children` is a function.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (item: T) => ReactNode",
      description: "A Header first, then ListBoxItems; or a function of each of `items`.",
    },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [{ key: "ArrowDown / ArrowUp", action: "Moves across section boundaries." }],
  a11y: {
    role: "group",
    name: "its Header, or aria-label",
    states: [],
    notes: ["The group is labelled by the Header element it contains."],
  },
  source: `const Demo = () =>
  createElement(
    ListBox,
    { "aria-label": "Menu", selectionMode: "single" },
    createElement(
      ListBoxSection,
      { id: "fruit" },
      createElement(Header, null, "Fruit"),
      createElement(ListBoxItem, { id: "apple" }, "Apple"),
      createElement(ListBoxItem, { id: "pear" }, "Pear"),
    ),
    createElement(
      ListBoxSection,
      { id: "veg" },
      createElement(Header, null, "Vegetables"),
      createElement(ListBoxItem, { id: "leek" }, "Leek"),
    ),
  );`,
} satisfies ComponentDoc;
