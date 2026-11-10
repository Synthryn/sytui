import { createElement } from "react";
import { Label } from "../label/label.ts";
import type { ComponentDoc } from "../shared/doc.ts";
import { Text } from "../text/text.ts";
import { Tag } from "./tag.ts";
import { TagGroup } from "./tag-group.ts";
import { TagList } from "./tag-list.ts";

// #region demo
const Demo = () =>
  createElement(
    TagGroup,
    { selectionMode: "multiple", defaultSelectedKeys: ["news"] },
    createElement(Label, null, "Topics"),
    createElement(
      TagList,
      null,
      createElement(Tag, { id: "news" }, "News"),
      createElement(Tag, { id: "travel" }, "Travel"),
      createElement(Tag, { id: "gaming" }, "Gaming"),
    ),
    createElement(Text, { slot: "description" }, "Pick what you follow"),
  );
// #endregion

export default {
  name: "TagGroup",
  slug: "tag-group",
  group: "Selection",
  description:
    "A labelled group of tags that can be selected and removed. The tags are one Tab stop and wrap onto lines; the arrow keys move between them.",
  Demo,
  variants: [
    {
      title: "Removable",
      Demo: () =>
        createElement(
          TagGroup,
          { "aria-label": "Recipients", onRemove: () => undefined },
          createElement(
            TagList,
            null,
            createElement(Tag, { id: "ada", textValue: "Ada" }, "Ada"),
            createElement(Tag, { id: "grace", textValue: "Grace" }, "Grace"),
          ),
        ),
    },
    {
      title: "Empty",
      Demo: () =>
        createElement(
          TagGroup,
          { "aria-label": "Filters" },
          createElement(TagList, { renderEmptyState: () => "No filters", children: [] }),
        ),
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "selectionMode",
      type: '"none" | "single" | "multiple"',
      default: '"none"',
      description: "How many items can be selected.",
    },
    {
      name: "selectionBehavior",
      type: '"toggle" | "replace"',
      default: '"toggle"',
      description:
        "Toggle: a press adds or removes an item. Replace: a press selects only that item, Shift extends, Ctrl toggles.",
    },
    {
      name: "selectedKeys",
      type: '"all" | Iterable<Key>',
      description: "The selected keys (controlled).",
    },
    {
      name: "defaultSelectedKeys",
      type: '"all" | Iterable<Key>',
      description: "The initially selected keys (uncontrolled).",
    },
    {
      name: "onSelectionChange",
      type: "(keys: Selection) => void",
      description: 'Called with the new set of keys, or "all".',
    },
    {
      name: "disabledKeys",
      type: "Iterable<Key>",
      description: "Items that cannot be focused or selected.",
    },
    {
      name: "disabledBehavior",
      type: '"all" | "selection"',
      default: '"all"',
      description: "`selection` keeps disabled items focusable and only blocks selecting them.",
    },
    {
      name: "disallowEmptySelection",
      type: "boolean",
      default: "false",
      description: "The last selected item cannot be deselected.",
    },
    {
      name: "onRemove",
      type: "(keys: Set<Key>) => void",
      description:
        "Called to remove tags: Backspace or Delete on a tag (every selected tag when it is selected) or its remove button. Without it tags cannot be removed.",
    },
    {
      name: "autoFocus",
      type: 'boolean | "first" | "last"',
      description: "Focuses an item on mount: the first selected, else the first or last.",
    },
    {
      name: "shouldFocusWrap",
      type: "boolean",
      default: "false",
      description: "Arrowing past either end continues at the other.",
    },
    {
      name: "escapeKeyBehavior",
      type: '"clearSelection" | "none"',
      default: '"clearSelection"',
      description: "What Escape does with a selection.",
    },
    {
      name: "disallowTypeAhead",
      type: "boolean",
      default: "false",
      description: "Typing does not move focus.",
    },
    {
      name: "disallowSelectAll",
      type: "boolean",
      default: "false",
      description: "Ctrl+A does not select every item.",
    },
    { name: "aria-label", type: "string", description: "Names the group when there is no Label." },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the group." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of an element describing the group.",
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
      type: "ReactNode | (values) => ReactNode",
      description: "A Label, a TagList and an optional description Text.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The group's host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [
    { key: "Tab", action: "Moves focus into the tags (one stop) and out of them." },
    {
      key: "ArrowRight / ArrowLeft",
      action: "Moves to the next or previous tag; mirrored in right-to-left.",
    },
    { key: "ArrowDown / ArrowUp", action: "Moves to a tag on the next or previous line." },
    { key: "Home / End", action: "Moves to the first or last tag." },
    { key: "Space", action: "Selects or toggles the focused tag." },
    { key: "Backspace / Delete", action: "Removes the focused tag, or every selected tag." },
    { key: "Escape", action: "Clears the selection." },
  ],
  a11y: {
    role: "grid",
    name: "Label or aria-label",
    states: ["disabled", "selected"],
    notes: [
      "The Label and description name and describe the `grid` of tags; each tag is a `row` with one `gridcell`.",
      "Roving focus: one tag is the Tab stop; remove buttons are off the Tab walk.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    TagGroup,
    { selectionMode: "multiple", defaultSelectedKeys: ["news"] },
    createElement(Label, null, "Topics"),
    createElement(
      TagList,
      null,
      createElement(Tag, { id: "news" }, "News"),
      createElement(Tag, { id: "travel" }, "Travel"),
      createElement(Tag, { id: "gaming" }, "Gaming"),
    ),
    createElement(Text, { slot: "description" }, "Pick what you follow"),
  );`,
} satisfies ComponentDoc;
