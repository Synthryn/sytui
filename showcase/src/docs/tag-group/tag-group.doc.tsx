import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Icon, Label, Tag, TagGroup, TagList, Text } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <TagGroup selectionMode="multiple" defaultSelectedKeys={["news"]}>
    <Label>Topics</Label>
    <TagList>
      <Tag id="news">News</Tag>
      <Tag id="travel">Travel</Tag>
      <Tag id="gaming">Gaming</Tag>
    </TagList>
    <Text slot="description">Pick what you follow</Text>
  </TagGroup>
);
// #endregion

// #region variant: Removable
const Removable = () => (
  <TagGroup aria-label="Recipients" onRemove={() => undefined}>
    <TagList>
      <Tag id="ada" textValue="Ada">
        Ada{" "}
        <Button slot="remove">
          <Icon name="close" />
        </Button>
      </Tag>
      <Tag id="grace" textValue="Grace">
        Grace{" "}
        <Button slot="remove">
          <Icon name="close" />
        </Button>
      </Tag>
    </TagList>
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

const doc: ComponentDoc = {
  name: "TagGroup",
  slug: "tag-group",
  group: "Selection",
  description:
    "A labelled group of tags that can be selected and removed. The tags are one Tab stop and wrap onto lines; the arrow keys move between them.",
  Demo,
  variants: [
    {
      title: "Removable",
      Demo: Removable,
      source: `const Removable = () => (
  <TagGroup aria-label="Recipients" onRemove={() => undefined}>
    <TagList>
      <Tag id="ada" textValue="Ada">
        Ada{" "}
        <Button slot="remove">
          <Icon name="close" />
        </Button>
      </Tag>
      <Tag id="grace" textValue="Grace">
        Grace{" "}
        <Button slot="remove">
          <Icon name="close" />
        </Button>
      </Tag>
    </TagList>
  </TagGroup>
);`,
    },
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
      name: "size",
      type: '"small" | "default" | "large" | "icon"',
      default: '"default"',
      description: "The height of its controls.",
    },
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
        "toggle: a press adds or removes a tag. replace: it selects only that tag; Shift extends, Ctrl toggles.",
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
        "Enables Backspace, Delete and the remove button. Backspace or Delete on a selected tag removes every selected one; the remove button removes its own tag.",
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
      description: "A string adds to the default utilities; a function replaces them.",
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
    {
      key: "Backspace / Delete",
      action: "Removes the focused tag, or every selected tag when the focused one is selected.",
    },
    { key: "Escape", action: "Clears the selection." },
  ],
  a11y: {
    role: "grid",
    name: "Label or aria-label",
    states: ["disabled", "selected"],
    notes: [
      "The Label and description name and describe the `grid` of tags; each tag is a `row` with one `gridcell`.",
      "Roving focus: one tag is the Tab stop; remove buttons are off the Tab walk.",
      "A tag and its remove button have a pointer target at least 48 px high (whole rows on the cell route), so the chip is a larger target than its text.",
    ],
  },
  source: `const Demo = () => (
  <TagGroup selectionMode="multiple" defaultSelectedKeys={["news"]}>
    <Label>Topics</Label>
    <TagList>
      <Tag id="news">News</Tag>
      <Tag id="travel">Travel</Tag>
      <Tag id="gaming">Gaming</Tag>
    </TagList>
    <Text slot="description">Pick what you follow</Text>
  </TagGroup>
);`,
};

export default doc;
