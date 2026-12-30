// One filled, rounded component, named by the environment, for `redraw-pixels.test.ts`. F2 takes
// it away and brings it back.
import { createElement as h, useState, type ReactElement } from "react";
import { Badge } from "../../src/components/badge/index.ts";
import { Button } from "../../src/components/button/index.ts";
import { Card } from "../../src/components/card/index.ts";
import { Chip } from "../../src/components/chip/index.ts";
import { Tab, TabList, TabPanel, Tabs } from "../../src/components/tabs/index.ts";
import { Tag, TagGroup, TagList } from "../../src/components/tag-group/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { ToggleButton } from "../../src/components/toggle-button/index.ts";

const COMPONENTS: Readonly<Record<string, () => ReactElement>> = {
  button: () => h(Button, null, "Save"),
  "focused-button": () => h(Button, { autoFocus: true }, "Save"),
  "toggle-button": () => h(ToggleButton, { defaultSelected: true }, "Bold"),
  badge: () => h(Badge, null, "New"),
  chip: () => h(Chip, null, "Filter"),
  tab: () =>
    h(
      Tabs,
      null,
      h(TabList, { "aria-label": "t" }, h(Tab, { id: "a" }, "One"), h(Tab, { id: "b" }, "Two")),
      h(TabPanel, { id: "a" }, "panel"),
      h(TabPanel, { id: "b" }, "panel"),
    ),
  tag: () =>
    h(
      TagGroup,
      { "aria-label": "t", selectionMode: "single", defaultSelectedKeys: ["a"] },
      h(TagList, null, h(Tag, { id: "a" }, "One")),
    ),
  card: () => h(Card, { className: "w-[16ch]" }, h("div", null, "Card")),
  input: () => h(TextField, { "aria-label": "t" }, h(Input, null)),
};

export function App(): ReactElement {
  const component = COMPONENTS[process.env.SYTUI_TEST_COMPONENT ?? ""];
  if (component === undefined) throw new Error("name a component in SYTUI_TEST_COMPONENT");
  const [shown, setShown] = useState(true);
  const focused = process.env.SYTUI_TEST_COMPONENT === "focused-button";
  return h(
    "div",
    {
      // The one focused component keeps the focus for itself.
      autoFocus: !focused,
      tabIndex: focused ? -1 : 0,
      className: "flex flex-col items-start p-1",
      onKeyDown: (event: { key: string }) => {
        if (event.key === "F2") setShown((now) => !now);
      },
    },
    shown ? component() : null,
  );
}
