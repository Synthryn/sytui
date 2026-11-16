import type { ComponentDoc } from "../shared/doc.ts";
import { Tab } from "./tab.ts";
import { TabList } from "./tab-list.ts";
import { TabPanel } from "./tab-panel.ts";
import { Tabs } from "./tabs.ts";

// #region demo
const Demo = () => (
  <Tabs>
    <TabList aria-label="Account">
      <Tab id="profile">Profile</Tab>
      <Tab id="security">Security</Tab>
      <Tab id="billing">Billing</Tab>
    </TabList>
    <TabPanel id="profile">Name, email and avatar</TabPanel>
    <TabPanel id="security">Password and sessions</TabPanel>
    <TabPanel id="billing">Plan and invoices</TabPanel>
  </Tabs>
);
// #endregion

// #region variant: Manual activation
const ManualActivation = () => (
  <Tabs keyboardActivation="manual">
    <TabList aria-label="Sections">
      <Tab id="one">One</Tab>
      <Tab id="two">Two</Tab>
    </TabList>
    <TabPanel id="one">First panel</TabPanel>
    <TabPanel id="two">Second panel</TabPanel>
  </Tabs>
);
// #endregion

// #region variant: Vertical with a disabled tab
const VerticalWithADisabledTab = () => (
  <Tabs orientation="vertical" disabledKeys={["logs"]}>
    <TabList aria-label="Server">
      <Tab id="status">Status</Tab>
      <Tab id="logs">Logs</Tab>
      <Tab id="config">Config</Tab>
    </TabList>
    <TabPanel id="status">All systems up</TabPanel>
    <TabPanel id="logs">No logs</TabPanel>
    <TabPanel id="config">Two settings</TabPanel>
  </Tabs>
);
// #endregion

export default {
  name: "Tabs",
  slug: "tabs",
  group: "Navigation",
  description:
    "A list of tabs and the panel of the selected one. The selected tab is the one Tab stop; the arrow keys move between tabs and, by default, select as they go.",
  Demo,
  variants: [
    {
      title: "Manual activation",
      Demo: ManualActivation,
      source: `const ManualActivation = () => (
  <Tabs keyboardActivation="manual">
    <TabList aria-label="Sections">
      <Tab id="one">One</Tab>
      <Tab id="two">Two</Tab>
    </TabList>
    <TabPanel id="one">First panel</TabPanel>
    <TabPanel id="two">Second panel</TabPanel>
  </Tabs>
);`,
    },
    {
      title: "Vertical with a disabled tab",
      Demo: VerticalWithADisabledTab,
      source: `const VerticalWithADisabledTab = () => (
  <Tabs orientation="vertical" disabledKeys={["logs"]}>
    <TabList aria-label="Server">
      <Tab id="status">Status</Tab>
      <Tab id="logs">Logs</Tab>
      <Tab id="config">Config</Tab>
    </TabList>
    <TabPanel id="status">All systems up</TabPanel>
    <TabPanel id="logs">No logs</TabPanel>
    <TabPanel id="config">Two settings</TabPanel>
  </Tabs>
);`,
    },
  ],
  props: [
    {
      name: "id",
      type: "string",
      description: "Element id; the tabs and panels derive theirs from it.",
    },
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      default: '"horizontal"',
      description:
        "Horizontal puts the tabs above the panel and moves with Left and Right; vertical puts them beside it and moves with Up and Down.",
    },
    {
      name: "keyboardActivation",
      type: '"automatic" | "manual"',
      default: '"automatic"',
      description:
        "Automatic selects a tab when it takes focus. Manual only focuses it: Enter, Space or a press selects.",
    },
    { name: "selectedKey", type: "Key", description: "The selected tab's key (controlled)." },
    {
      name: "defaultSelectedKey",
      type: "Key",
      description: "The initially selected tab (uncontrolled); default the first enabled tab.",
    },
    {
      name: "onSelectionChange",
      type: "(key: Key) => void",
      description: "Called with the key of the tab that was selected.",
    },
    {
      name: "disabledKeys",
      type: "Iterable<Key>",
      description: "Tabs that cannot be focused or selected.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Disables every tab: the selection stays visible but nothing can be chosen.",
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
      description: "A TabList and a TabPanel for each tab.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The container's host element." },
  ],
  renderProps: [
    { name: "orientation", type: '"horizontal" | "vertical"', description: "The layout axis." },
  ],
  dataAttributes: [
    { name: "data-orientation", description: "The layout axis, horizontal or vertical." },
  ],
  keys: [
    { key: "Tab", action: "Moves focus to the selected tab, then to the panel's content." },
    {
      key: "ArrowRight / ArrowLeft",
      action:
        "Moves to the next or previous tab, wrapping; mirrored in right-to-left (horizontal).",
    },
    {
      key: "ArrowDown / ArrowUp",
      action: "Moves to the next or previous tab, wrapping (vertical).",
    },
    { key: "Home / End", action: "Moves to the first or last enabled tab." },
    { key: "Enter / Space", action: "Selects the focused tab (manual activation)." },
  ],
  a11y: {
    role: "tablist",
    name: "aria-label or aria-labelledby on the TabList",
    states: ["selected", "disabled", "orientation"],
    notes: [
      "Each tab is a `tab` that is selected or not; the shown panel is a `tabpanel` named by its tab.",
      "The tablist publishes its `orientation`; `aria-controls` and `aria-posinset` are carried as props only.",
      "A Tab has no `href`: a terminal has nowhere to navigate, so selection and `onSelectionChange` do the work.",
    ],
  },
  source: `const Demo = () => (
  <Tabs>
    <TabList aria-label="Account">
      <Tab id="profile">Profile</Tab>
      <Tab id="security">Security</Tab>
      <Tab id="billing">Billing</Tab>
    </TabList>
    <TabPanel id="profile">Name, email and avatar</TabPanel>
    <TabPanel id="security">Password and sessions</TabPanel>
    <TabPanel id="billing">Plan and invoices</TabPanel>
  </Tabs>
);`,
} satisfies ComponentDoc;
