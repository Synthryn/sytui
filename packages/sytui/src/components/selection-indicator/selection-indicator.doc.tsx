import { RadioGroup } from "../radio-group/radio-group.ts";
import { Radio } from "../radio-group/radio.ts";
import type { ComponentDoc } from "../shared/doc.ts";
import { Tab } from "../tabs/tab.ts";
import { TabList } from "../tabs/tab-list.ts";
import { TabPanel } from "../tabs/tab-panel.ts";
import { Tabs } from "../tabs/tabs.ts";
import { ToggleButtonGroup } from "../toggle-button-group/toggle-button-group.ts";
import { ToggleButton } from "../toggle-button/toggle-button.ts";
import { SelectionIndicator } from "./selection-indicator.ts";

// #region demo
const Demo = () => (
  <Tabs>
    <TabList aria-label="Mode">
      <Tab
        id="edit"
        textValue="Edit"
        className="relative flex px-2 data-[selected]:text-primary-foreground"
      >
        <SelectionIndicator />
        Edit
      </Tab>
      <Tab
        id="preview"
        textValue="Preview"
        className="relative flex px-2 data-[selected]:text-primary-foreground"
      >
        <SelectionIndicator />
        Preview
      </Tab>
    </TabList>
    <TabPanel id="edit">Compose text</TabPanel>
    <TabPanel id="preview">Rendered text</TabPanel>
  </Tabs>
);
// #endregion

// #region variant: In a ToggleButtonGroup
const InAToggleButtonGroup = () => (
  <ToggleButtonGroup aria-label="Align" defaultSelectedKeys={["left"]} disallowEmptySelection>
    <ToggleButton
      id="left"
      className="relative flex px-2 bg-muted data-[selected]:text-primary-foreground"
    >
      <SelectionIndicator />
      Left
    </ToggleButton>
    <ToggleButton
      id="right"
      className="relative flex px-2 bg-muted data-[selected]:text-primary-foreground"
    >
      <SelectionIndicator />
      Right
    </ToggleButton>
  </ToggleButtonGroup>
);
// #endregion

// #region variant: In a RadioGroup, 400 ms
const InARadioGroup400Ms = () => (
  <RadioGroup aria-label="Size" defaultValue="small">
    <Radio
      value="small"
      className="relative flex flex-row gap-1 data-[selected]:text-primary-foreground"
    >
      <SelectionIndicator duration={400} />
      Small
    </Radio>
    <Radio
      value="large"
      className="relative flex flex-row gap-1 data-[selected]:text-primary-foreground"
    >
      <SelectionIndicator duration={400} />
      Large
    </Radio>
  </RadioGroup>
);
// #endregion

export default {
  name: "SelectionIndicator",
  slug: "selection-indicator",
  group: "Selection",
  description:
    "A mark inside a Tab, ToggleButton or Radio that shows only while that item is selected and glides to the next one when the selection moves. It animates on terminals that draw graphics and appears in place on the others.",
  Demo,
  variants: [
    {
      title: "In a ToggleButtonGroup",
      Demo: InAToggleButtonGroup,
      source: `const InAToggleButtonGroup = () => (
  <ToggleButtonGroup aria-label="Align" defaultSelectedKeys={["left"]} disallowEmptySelection>
    <ToggleButton
      id="left"
      className="relative flex px-2 bg-muted data-[selected]:text-primary-foreground"
    >
      <SelectionIndicator />
      Left
    </ToggleButton>
    <ToggleButton
      id="right"
      className="relative flex px-2 bg-muted data-[selected]:text-primary-foreground"
    >
      <SelectionIndicator />
      Right
    </ToggleButton>
  </ToggleButtonGroup>
);`,
    },
    {
      title: "In a RadioGroup, 400 ms",
      Demo: InARadioGroup400Ms,
      source: `const InARadioGroup400Ms = () => (
  <RadioGroup aria-label="Size" defaultValue="small">
    <Radio
      value="small"
      className="relative flex flex-row gap-1 data-[selected]:text-primary-foreground"
    >
      <SelectionIndicator duration={400} />
      Small
    </Radio>
    <Radio
      value="large"
      className="relative flex flex-row gap-1 data-[selected]:text-primary-foreground"
    >
      <SelectionIndicator duration={400} />
      Large
    </Radio>
  </RadioGroup>
);`,
    },
  ],
  props: [
    {
      name: "isSelected",
      type: "boolean",
      description:
        "Shows the indicator whatever the item it sits in; by default it follows that item.",
    },
    {
      name: "duration",
      type: "number",
      default: "200",
      description: "How long the move to the next item takes, in milliseconds.",
    },
    { name: "id", type: "string", description: "The element id." },
    {
      name: "className",
      type: "string | (values) => string",
      default: "absolute inset-0 bg-primary",
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations; the function's defaultStyle carries the move's own.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "Content of the indicator.",
    },
  ],
  renderProps: [
    {
      name: "isEntering",
      type: "boolean",
      description: "The indicator arrived from another item and has not settled yet.",
    },
  ],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "none",
    name: "None",
    states: [],
    notes: [
      "The indicator is hidden from assistive technology and ignores the pointer; the item's own selected state carries the meaning.",
      "The item must be relative (Tab, ToggleButton and Radio are by default) for the indicator to fill it. Put the indicator first in the item: content after it paints over it.",
      "Tabs, ToggleButtonGroup and RadioGroup scope a SharedElementTransition, so no wiring is needed; outside one the indicator appears without moving.",
      "Under reduced motion the indicator is in place at once.",
    ],
  },
  source: `const Demo = () => (
  <Tabs>
    <TabList aria-label="Mode">
      <Tab
        id="edit"
        textValue="Edit"
        className="relative flex px-2 data-[selected]:text-primary-foreground"
      >
        <SelectionIndicator />
        Edit
      </Tab>
      <Tab
        id="preview"
        textValue="Preview"
        className="relative flex px-2 data-[selected]:text-primary-foreground"
      >
        <SelectionIndicator />
        Preview
      </Tab>
    </TabList>
    <TabPanel id="edit">Compose text</TabPanel>
    <TabPanel id="preview">Rendered text</TabPanel>
  </Tabs>
);`,
} satisfies ComponentDoc;
