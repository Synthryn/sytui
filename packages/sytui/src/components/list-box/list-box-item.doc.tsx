import { Button } from "../button/button.ts";
import type { ComponentDoc } from "../shared/doc.ts";
import { ListBox } from "./list-box.ts";
import { ListBoxItem } from "./list-box-item.ts";

// #region demo
const Demo = () => (
  <ListBox
    aria-label="Tasks"
    selectionMode="single"
    defaultSelectedKeys={["write"]}
    disabledKeys={["ship"]}
  >
    <ListBoxItem id="write">Write</ListBoxItem>
    <ListBoxItem id="review" textValue="Review">
      {({ isSelected }) => (isSelected ? "Review (picked)" : "Review")}
    </ListBoxItem>
    <ListBoxItem id="ship" textValue="Ship">
      Ship
    </ListBoxItem>
  </ListBox>
);
// #endregion

// #region variant: Reached by Tab from another control
const ReachedByTabFromAnotherControl = () => (
  <view className="flex flex-col gap-1">
    <Button>Before</Button>
    <ListBox aria-label="Steps">
      <ListBoxItem id="one">One</ListBoxItem>
      <ListBoxItem id="two">Two</ListBoxItem>
    </ListBox>
  </view>
);
// #endregion

export default {
  name: "ListBoxItem",
  slug: "list-box-item",
  group: "Selection",
  description:
    "One option of a ListBox. Its id is the key; string children, textValue or aria-label give the text typeahead matches.",
  Demo,
  variants: [
    {
      title: "Reached by Tab from another control",
      Demo: ReachedByTabFromAnotherControl,
      source: `const ReachedByTabFromAnotherControl = () => (
  <view className="flex flex-col gap-1">
    <Button>Before</Button>
    <ListBox aria-label="Steps">
      <ListBoxItem id="one">One</ListBoxItem>
      <ListBoxItem id="two">Two</ListBoxItem>
    </ListBox>
  </view>
);`,
    },
  ],
  props: [
    { name: "id", type: "Key", description: "The item's key; unique in the list." },
    {
      name: "textValue",
      type: "string",
      description: "The text typeahead matches when the children are not a string.",
    },
    { name: "aria-label", type: "string", description: "Names the option when it has no text." },
    { name: "isDisabled", type: "boolean", description: "Not focusable and not selectable." },
    {
      name: "onAction",
      type: "() => void",
      description: "Runs when the item is pressed or Enter is pressed on it.",
    },
    {
      name: "onHoverStart",
      type: "(event: StateEvent) => void",
      description: "The pointer enters the item.",
    },
    {
      name: "onHoverEnd",
      type: "(event: StateEvent) => void",
      description: "The pointer leaves the item.",
    },
    {
      name: "onHoverChange",
      type: "(isHovering: boolean) => void",
      description: "Hover started or ended.",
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
      description: "The item's content.",
    },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the item." },
    { name: "isPressed", type: "boolean", description: "A mouse button is held on the item." },
    { name: "isSelected", type: "boolean", description: "The item is selected." },
    { name: "isFocused", type: "boolean", description: "The item has focus." },
    {
      name: "isFocusVisible",
      type: "boolean",
      description: "The item has focus from the keyboard.",
    },
    { name: "isDisabled", type: "boolean", description: "The item is disabled." },
    {
      name: "selectionMode",
      type: '"none" | "single" | "multiple"',
      description: "The list's selection mode.",
    },
    {
      name: "selectionBehavior",
      type: '"toggle" | "replace"',
      description: "The list's selection behavior.",
    },
    { name: "allowsSelection", type: "boolean", description: "A press can select the item." },
    { name: "hasAction", type: "boolean", description: "A press or Enter runs an action." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over the item." },
    { name: "data-pressed", description: "Present while a mouse button is held on the item." },
    { name: "data-selected", description: "Present while the item is selected." },
    { name: "data-focused", description: "Present while the item has focus." },
    {
      name: "data-focus-visible",
      description: "Present while the item has focus from the keyboard.",
    },
    { name: "data-disabled", description: "Present while the item is disabled." },
  ],
  keys: [
    { key: "Space", action: "Selects or toggles the item." },
    { key: "Enter", action: "Runs the item's action, or selects it when it has none." },
  ],
  a11y: {
    role: "option",
    name: "text content or aria-label",
    states: ["disabled", "selected"],
    notes: [
      "A wrapper component that only forwards props to ListBoxItem works as an item type; one that uses hooks needs asCollectionItem(Wrapper, ListBoxItem).",
    ],
  },
  source: `const Demo = () => (
  <ListBox
    aria-label="Tasks"
    selectionMode="single"
    defaultSelectedKeys={["write"]}
    disabledKeys={["ship"]}
  >
    <ListBoxItem id="write">Write</ListBoxItem>
    <ListBoxItem id="review" textValue="Review">
      {({ isSelected }) => (isSelected ? "Review (picked)" : "Review")}
    </ListBoxItem>
    <ListBoxItem id="ship" textValue="Ship">
      Ship
    </ListBoxItem>
  </ListBox>
);`,
} satisfies ComponentDoc;
