import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Tab } from "./tab.ts";
import { TabList } from "./tab-list.ts";
import { TabPanel } from "./tab-panel.ts";
import { Tabs } from "./tabs.ts";

// #region demo
const Demo = () =>
  createElement(
    Tabs,
    { defaultSelectedKey: "log" },
    createElement(
      TabList,
      { "aria-label": "Output" },
      createElement(Tab, { id: "log" }, "Log"),
      createElement(Tab, { id: "errors" }, "Errors"),
    ),
    createElement(TabPanel, { id: "log" }, "Build finished"),
    createElement(TabPanel, { id: "errors" }, "No errors"),
  );
// #endregion

export default {
  name: "TabPanel",
  slug: "tab-panel",
  group: "Navigation",
  description:
    "The content of one tab. It shows while that tab is selected and is not mounted otherwise.",
  Demo,
  props: [
    {
      name: "id",
      type: "Key",
      description:
        "The id of the Tab this panel belongs to; without it the panel shows for whichever tab is selected.",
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
      description: "The panel's content.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The panel's host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [{ key: "Tab", action: "Moves from the selected tab into the panel's focusable content." }],
  a11y: {
    role: "tabpanel",
    name: "The text of its tab",
    states: [],
    notes: [
      "The panel is named through aria-labelledby on its tab.",
      "A panel unmounts when its tab is not selected, so its state is not kept.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    Tabs,
    { defaultSelectedKey: "log" },
    createElement(
      TabList,
      { "aria-label": "Output" },
      createElement(Tab, { id: "log" }, "Log"),
      createElement(Tab, { id: "errors" }, "Errors"),
    ),
    createElement(TabPanel, { id: "log" }, "Build finished"),
    createElement(TabPanel, { id: "errors" }, "No errors"),
  );`,
} satisfies ComponentDoc;
