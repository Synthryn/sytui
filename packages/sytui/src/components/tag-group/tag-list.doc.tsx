import type { ComponentDoc } from "../shared/doc.ts";
import { Tag } from "./tag.ts";
import { TagGroup } from "./tag-group.ts";
import { TagList } from "./tag-list.ts";

// #region demo
const Demo = () => (
  <TagGroup aria-label="Colors" selectionMode="single">
    <TagList<{ id: string }>
      items={[{ id: "red" }, { id: "green" }, { id: "blue" }]}
      children={(item) => <Tag id={item.id}>{item.id}</Tag>}
    />
  </TagGroup>
);
// #endregion

// #region variant: Empty
const Empty = () => (
  <TagGroup aria-label="Filters">
    <TagList renderEmptyState={() => "No filters"} children={[]} />
  </TagGroup>
);
// #endregion

export default {
  name: "TagList",
  slug: "tag-list",
  group: "Selection",
  description:
    "The tags of a TagGroup: static Tags, or items with a function child. The tags wrap onto further lines, mirrored in right-to-left.",
  Demo,
  variants: [
    {
      title: "Empty",
      Demo: Empty,
      source: `const Empty = () => (
  <TagGroup aria-label="Filters">
    <TagList renderEmptyState={() => "No filters"} children={[]} />
  </TagGroup>
);`,
    },
  ],
  props: [
    {
      name: "items",
      type: "Iterable<T>",
      description: "The objects `children` renders as tags, when `children` is a function.",
    },
    {
      name: "dependencies",
      type: "readonly unknown[]",
      description: "Values the tag function reads besides the item; a change rebuilds every tag.",
    },
    {
      name: "renderEmptyState",
      type: "(values) => ReactNode",
      description: "What to show while there are no tags.",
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
      description: "Tags, or a function of each of `items`.",
    },
  ],
  renderProps: [
    { name: "isEmpty", type: "boolean", description: "The list has no tags." },
    { name: "isFocused", type: "boolean", description: "Focus is on one of the tags." },
    { name: "isFocusWithin", type: "boolean", description: "Focus is on one of the tags." },
  ],
  dataAttributes: [
    { name: "data-empty", description: "Present while the list has no tags." },
    { name: "data-focused", description: "Present while a tag has focus." },
    { name: "data-focus-within", description: "Present while a tag has focus." },
  ],
  keys: [
    { key: "Tab", action: "Moves focus into the tags (one stop) and out of them." },
    { key: "Arrow keys", action: "Move between tags; Left and Right mirror in right-to-left." },
    { key: "Backspace / Delete", action: "Removes the focused tag, or every selected tag." },
  ],
  a11y: {
    role: "grid",
    name: "the TagGroup's Label or aria-label",
    states: [],
    notes: ["A TagList outside a TagGroup throws."],
  },
  source: `const Demo = () => (
  <TagGroup aria-label="Colors" selectionMode="single">
    <TagList<{ id: string }>
      items={[{ id: "red" }, { id: "green" }, { id: "blue" }]}
      children={(item) => <Tag id={item.id}>{item.id}</Tag>}
    />
  </TagGroup>
);`,
} satisfies ComponentDoc;
