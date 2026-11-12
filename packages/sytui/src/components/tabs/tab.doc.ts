import { createElement } from "react";
import { Button } from "../button/button.ts";
import type { ComponentDoc } from "../shared/doc.ts";
import { Tab } from "./tab.ts";
import { TabList } from "./tab-list.ts";
import { TabPanel } from "./tab-panel.ts";
import { Tabs } from "./tabs.ts";

// #region demo
const Demo = () =>
  createElement(
    Tabs,
    { orientation: "vertical", className: "flex flex-col" },
    createElement(
      TabList,
      { "aria-label": "Mode" },
      createElement(Tab, { id: "edit" }, "Edit"),
      createElement(Tab, { id: "preview" }, "Preview"),
      createElement(Tab, { id: "history", isDisabled: true }, "History"),
    ),
    createElement(TabPanel, { id: "edit" }, "Compose text"),
    createElement(TabPanel, { id: "preview" }, "Rendered text"),
    createElement(TabPanel, { id: "history" }, "Past versions"),
  );
// #endregion

export default {
  name: "Tab",
  slug: "tab",
  group: "Navigation",
  description:
    "One tab of a TabList. It only describes the tab: its id is the key of the TabPanel it shows and its children are the label.",
  Demo,
  variants: [
    {
      title: "Reached by Tab from another control",
      Demo: () =>
        createElement(
          "view",
          { className: "flex flex-col" },
          createElement(Button, null, "Before"),
          createElement(
            Tabs,
            null,
            createElement(
              TabList,
              { "aria-label": "Steps" },
              createElement(Tab, { id: "one" }, "One"),
              createElement(Tab, { id: "two" }, "Two"),
            ),
            createElement(TabPanel, null, "Body"),
          ),
        ),
    },
  ],
  props: [
    {
      name: "id",
      type: "Key",
      description: "The tab's key: the id of its TabPanel; unique in the list.",
    },
    {
      name: "textValue",
      type: "string",
      description: "The text typeahead matches; defaults to string children, then aria-label.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "The name when the children carry no text.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "The tab cannot be focused or selected.",
    },
    {
      name: "onHoverStart",
      type: "(event) => void",
      description: "Called when the pointer enters the tab.",
    },
    {
      name: "onHoverEnd",
      type: "(event) => void",
      description: "Called when the pointer leaves the tab.",
    },
    {
      name: "onHoverChange",
      type: "(isHovering: boolean) => void",
      description: "Called when hover starts or ends.",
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
      description: "The tab's label.",
    },
  ],
  renderProps: [
    { name: "isSelected", type: "boolean", description: "The tab is the selected one." },
    { name: "isHovered", type: "boolean", description: "The pointer is over the tab." },
    { name: "isPressed", type: "boolean", description: "The tab is being pressed." },
    { name: "isFocused", type: "boolean", description: "The tab has focus." },
    { name: "isFocusVisible", type: "boolean", description: "The tab has keyboard focus." },
    { name: "isDisabled", type: "boolean", description: "The tab is disabled." },
  ],
  dataAttributes: [
    { name: "data-selected", description: "The tab is selected." },
    { name: "data-hovered", description: "The pointer is over the tab." },
    { name: "data-pressed", description: "The tab is pressed." },
    { name: "data-focused", description: "The tab has focus." },
    { name: "data-focus-visible", description: "The tab has keyboard focus." },
    { name: "data-disabled", description: "The tab is disabled." },
  ],
  keys: [
    { key: "Enter / Space", action: "Selects the tab (manual activation)." },
    { key: "Press", action: "Selects the tab and focuses it." },
  ],
  a11y: {
    role: "tab",
    name: "Its text or aria-label",
    states: ["selected", "disabled"],
    notes: ["The tab is mounted by its TabList; this element is never mounted itself."],
  },
  source: `const Demo = () =>
  createElement(
    Tabs,
    { orientation: "vertical", className: "flex flex-col" },
    createElement(
      TabList,
      { "aria-label": "Mode" },
      createElement(Tab, { id: "edit" }, "Edit"),
      createElement(Tab, { id: "preview" }, "Preview"),
      createElement(Tab, { id: "history", isDisabled: true }, "History"),
    ),
    createElement(TabPanel, { id: "edit" }, "Compose text"),
    createElement(TabPanel, { id: "preview" }, "Rendered text"),
    createElement(TabPanel, { id: "history" }, "Past versions"),
  );`,
} satisfies ComponentDoc;
