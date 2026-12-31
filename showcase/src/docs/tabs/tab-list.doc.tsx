import type { ComponentDoc } from "../shared/doc.ts";
import { Tab, TabList, TabPanel, Tabs } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <Tabs defaultSelectedKey="files">
    <TabList aria-label="Views">
      <Tab id="files">Files</Tab>
      <Tab id="search">Search</Tab>
    </TabList>
    <TabPanel id="files">3 files</TabPanel>
    <TabPanel id="search">No results</TabPanel>
  </Tabs>
);
// #endregion

// #region variant: From items
const FromItems = () => (
  <Tabs>
    <TabList<{ id: string; title: string }>
      aria-label="Pages"
      items={[
        { id: "home", title: "Home" },
        { id: "docs", title: "Docs" },
      ]}
      children={(item) => <Tab id={item.id}>{item.title}</Tab>}
    />
    <TabPanel>Page content</TabPanel>
  </Tabs>
);
// #endregion

const doc: ComponentDoc = {
  name: "TabList",
  slug: "tab-list",
  group: "Navigation",
  description:
    "The row or column of tabs inside Tabs: static Tab children, or items with a function child. It owns the keyboard.",
  Demo,
  variants: [
    {
      title: "From items",
      Demo: FromItems,
      source: `const FromItems = () => (
  <Tabs>
    <TabList<{ id: string; title: string }>
      aria-label="Pages"
      items={[
        { id: "home", title: "Home" },
        { id: "docs", title: "Docs" },
      ]}
      children={(item) => <Tab id={item.id}>{item.title}</Tab>}
    />
    <TabPanel>Page content</TabPanel>
  </Tabs>
);`,
    },
  ],
  props: [
    {
      name: "size",
      type: '"small" | "default" | "large"',
      default: '"default"',
      description: "The height of its controls.",
    },
    {
      name: "items",
      type: "Iterable<T>",
      description: "The objects a function child turns into tabs.",
    },
    {
      name: "dependencies",
      type: "readonly unknown[]",
      description: "Values the function child reads besides the item; a change rebuilds every tab.",
    },
    { name: "aria-label", type: "string", description: "Names the tab list." },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the list." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of an element describing the list.",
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
      type: "ReactNode | (item: T) => ReactNode",
      description: "Tab elements, or a function of each of `items`.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The list's host element." },
  ],
  renderProps: [
    { name: "orientation", type: '"horizontal" | "vertical"', description: "The layout axis." },
  ],
  dataAttributes: [
    { name: "data-orientation", description: "The layout axis, horizontal or vertical." },
  ],
  keys: [
    { key: "Tab", action: "Moves focus to the selected tab and out of the list." },
    { key: "ArrowRight / ArrowLeft", action: "Moves to the next or previous tab (horizontal)." },
    { key: "ArrowDown / ArrowUp", action: "Moves to the next or previous tab (vertical)." },
    { key: "Home / End", action: "Moves to the first or last enabled tab." },
    { key: "Typing", action: "Moves to the tab whose text starts with what was typed." },
  ],
  a11y: {
    role: "tablist",
    name: "aria-label or aria-labelledby",
    states: ["orientation"],
    notes: ["A TabList belongs inside Tabs and throws outside it."],
  },
  source: `const Demo = () => (
  <Tabs defaultSelectedKey="files">
    <TabList aria-label="Views">
      <Tab id="files">Files</Tab>
      <Tab id="search">Search</Tab>
    </TabList>
    <TabPanel id="files">3 files</TabPanel>
    <TabPanel id="search">No results</TabPanel>
  </Tabs>
);`,
};

export default doc;
