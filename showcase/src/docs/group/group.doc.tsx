import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Group } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <Group aria-label="Toolbar" className="flex gap-1">
    <Button size="small" variant="quiet">
      Bold
    </Button>
    <Button size="small" variant="quiet">
      Italic
    </Button>
  </Group>
);
// #endregion

// #region variant: Disabled and invalid
const DisabledAndInvalid = () => (
  <div className="flex flex-col gap-1">
    <Group
      aria-label="Address"
      isDisabled
      className="flex gap-1 px-2 rounded-lg bg-muted text-muted-foreground"
    >
      <span>Disabled: Street, 12 Elm</span>
    </Group>
    <Group
      aria-label="Postcode"
      isInvalid
      className="flex gap-1 px-2 rounded-lg bg-muted data-[invalid]:bg-destructive data-[invalid]:text-destructive-foreground"
    >
      <span>Invalid: 9021</span>
    </Group>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "Group",
  slug: "group",
  group: "Layout",
  description:
    "Lays out related controls as one group and exposes hover and focus-within for styling.",
  Demo,
  variants: [
    {
      title: "Disabled and invalid",
      Demo: DisabledAndInvalid,
      source: `const DisabledAndInvalid = () => (
  <div className="flex flex-col gap-1">
    <Group
      aria-label="Address"
      isDisabled
      className="flex gap-1 px-2 rounded-lg bg-muted text-muted-foreground"
    >
      <span>Disabled: Street, 12 Elm</span>
    </Group>
    <Group
      aria-label="Postcode"
      isInvalid
      className="flex gap-1 px-2 rounded-lg bg-muted data-[invalid]:bg-destructive data-[invalid]:text-destructive-foreground"
    >
      <span>Invalid: 9021</span>
    </Group>
  </div>
);`,
    },
  ],
  props: [
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "The field's value cannot change.",
    },
    {
      name: "isRequired",
      type: "boolean",
      default: "false",
      description: "The field needs a value.",
    },
    { name: "id", type: "string", description: "Element id." },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Disables hover tracking and publishes the disabled state.",
    },
    {
      name: "isInvalid",
      type: "boolean",
      default: "false",
      description: "Marks the group invalid for styling.",
    },
    {
      name: "size",
      type: '"small" | "default" | "large"',
      default: '"default"',
      description:
        "Height of a field's box: small is one row, default two rows as pixels and three as characters, large three. The input and buttons inside match.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "Names the group; without it the text of its content names it.",
    },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the group." },
    { name: "slot", type: "string | null", description: "Names the slot of GroupContext to read." },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex"; inside a field, the field\'s rounded box',
      description:
        "A string adds to the default utilities; a function replaces them. The input inside then draws its own box.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "The grouped controls.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The group's host element." },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the group." },
    { name: "isFocusWithin", type: "boolean", description: "A descendant holds focus." },
    { name: "isDisabled", type: "boolean", description: "The group is disabled." },
    { name: "isInvalid", type: "boolean", description: "The group is invalid." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over the group." },
    { name: "data-focus-within", description: "Present while a descendant holds focus." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-invalid", description: "Present while invalid." },
  ],
  keys: [],
  a11y: {
    role: "group",
    name: "aria-label",
    states: ["disabled"],
    notes: ["Named by aria-label, else by its text; a group with neither is not published."],
  },
  source: `const Demo = () => (
  <Group aria-label="Toolbar" className="flex gap-1">
    <Button size="small" variant="quiet">
      Bold
    </Button>
    <Button size="small" variant="quiet">
      Italic
    </Button>
  </Group>
);`,
};

export default doc;
