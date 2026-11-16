import { Button } from "../button/button.ts";
import type { ComponentDoc } from "../shared/doc.ts";
import { GridList } from "./grid-list.ts";
import { GridListItem } from "./grid-list-item.ts";

// #region demo
const Demo = () => (
  <GridList aria-label="Tasks" selectionMode="single" defaultSelectedKeys={["write"]}>
    <GridListItem id="write" textValue="Write">
      Write
    </GridListItem>
    <GridListItem id="review" textValue="Review">
      <text>Review</text>
      <Button aria-label="Edit Review" variant="secondary">
        Edit
      </Button>
    </GridListItem>
    <GridListItem id="ship" textValue="Ship" isDisabled>
      Ship
    </GridListItem>
  </GridList>
);
// #endregion

// #region variant: Reached by Tab from another control
const ReachedByTabFromAnotherControl = () => (
  <view className="flex flex-col gap-1">
    <Button>Before</Button>
    <GridList aria-label="Steps">
      <GridListItem id="one">One</GridListItem>
      <GridListItem id="two">Two</GridListItem>
    </GridList>
  </view>
);
// #endregion

export default {
  name: "GridListItem",
  slug: "grid-list-item",
  group: "Selection",
  description:
    'One row of a GridList. Its id is the key; its content may hold buttons and a Checkbox with slot="selection".',
  Demo,
  variants: [
    {
      title: "Reached by Tab from another control",
      Demo: ReachedByTabFromAnotherControl,
      source: `const ReachedByTabFromAnotherControl = () => (
  <view className="flex flex-col gap-1">
    <Button>Before</Button>
    <GridList aria-label="Steps">
      <GridListItem id="one">One</GridListItem>
      <GridListItem id="two">Two</GridListItem>
    </GridList>
  </view>
);`,
    },
  ],
  props: [
    { name: "id", type: "Key", description: "The row's key; unique in the list." },
    {
      name: "textValue",
      type: "string",
      description: "The text typeahead matches when the children are not a string.",
    },
    { name: "aria-label", type: "string", description: "Names the row when it has no text." },
    { name: "isDisabled", type: "boolean", description: "Not focusable and not selectable." },
    {
      name: "onAction",
      type: "() => void",
      description: "Runs when the row is pressed or Enter is pressed on it.",
    },
    {
      name: "onHoverStart",
      type: "(event: StateEvent) => void",
      description: "The pointer enters the row.",
    },
    {
      name: "onHoverEnd",
      type: "(event: StateEvent) => void",
      description: "The pointer leaves the row.",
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
      description: "The row's content.",
    },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the row." },
    { name: "isPressed", type: "boolean", description: "A mouse button is held on the row." },
    { name: "isSelected", type: "boolean", description: "The row is selected." },
    { name: "isFocused", type: "boolean", description: "The row has focus." },
    {
      name: "isFocusVisible",
      type: "boolean",
      description: "The row has focus from the keyboard.",
    },
    { name: "isDisabled", type: "boolean", description: "The row is disabled." },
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
    { name: "allowsSelection", type: "boolean", description: "A press can select the row." },
    { name: "hasAction", type: "boolean", description: "A press or Enter runs an action." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over the row." },
    { name: "data-pressed", description: "Present while a mouse button is held on the row." },
    { name: "data-selected", description: "Present while the row is selected." },
    { name: "data-focused", description: "Present while the row has focus." },
    {
      name: "data-focus-visible",
      description: "Present while the row has focus from the keyboard.",
    },
    { name: "data-disabled", description: "Present while the row is disabled." },
  ],
  keys: [
    { key: "Space", action: "Selects or toggles the row." },
    { key: "Enter", action: "Runs the row's action, or selects it when it has none." },
  ],
  a11y: {
    role: "row",
    name: "text content or aria-label",
    states: ["disabled", "selected"],
    notes: [
      "Its content is wrapped in one `gridcell`.",
      "Buttons inside the row are off the Tab walk; Left and Right from the row reach them.",
    ],
  },
  source: `const Demo = () => (
  <GridList aria-label="Tasks" selectionMode="single" defaultSelectedKeys={["write"]}>
    <GridListItem id="write" textValue="Write">
      Write
    </GridListItem>
    <GridListItem id="review" textValue="Review">
      <text>Review</text>
      <Button aria-label="Edit Review" variant="secondary">
        Edit
      </Button>
    </GridListItem>
    <GridListItem id="ship" textValue="Ship" isDisabled>
      Ship
    </GridListItem>
  </GridList>
);`,
} satisfies ComponentDoc;
