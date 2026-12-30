export function pointerScenarios(kit) {
  const { S, h, add, sel, select, table, items, options } = kit;
  const {
    ListBox,
    GridList,
    GridListItem,
    Menu,
    MenuItem,
    MenuTrigger,
    Button,
    Popover,
    DialogTrigger,
    Modal,
    Dialog,
    Heading,
    Tabs,
    TabList,
    Tab,
    TabPanel,
    RadioGroup,
    Radio,
    ToggleButton,
    ToggleButtonGroup,
  } = S;
  // Pointer with modifiers, hover, outside press, ends and disabled items: added in this pass, not in Part 8.
  const list = (props) => (log) =>
    h(
      ListBox,
      {
        "aria-label": "l",
        selectionMode: "multiple",
        ...props,
        onSelectionChange: sel(log, "sel"),
        onAction: props.act ? (k) => log.push(`action:${k}`) : undefined,
      },
      ...options(),
    );
  add("Pointer: ListBox toggle mode, Shift+click", list({}), [
    "@click:option:alpha",
    "@click+shift:option:charlie",
    "@click+ctrl:option:echo",
    "@click:option:bravo",
  ]);
  add("Pointer: ListBox replace mode, modifiers", list({ selectionBehavior: "replace" }), [
    "@click:option:alpha",
    "@click+shift:option:charlie",
    "@click+ctrl:option:echo",
    "@click+ctrl:option:alpha",
    "@click:option:bravo",
  ]);
  add(
    "Pointer: GridList replace mode, double click acts",
    (log) =>
      h(
        GridList,
        {
          "aria-label": "g",
          selectionMode: "multiple",
          selectionBehavior: "replace",
          onSelectionChange: sel(log, "sel"),
          onAction: (k) => log.push(`action:${k}`),
        },
        ...items.map((n) => h(GridListItem, { key: n, id: n, textValue: n }, n)),
      ),
    ["@click:row:alpha", "@click:row:charlie", "@dblclick:row:charlie", "{Enter}"],
  );
  add("Keyboard: ListBox replace mode", list({ selectionBehavior: "replace" }), [
    "@focus-first",
    "{ArrowDown}",
    "{Shift+ArrowDown}",
    "{ArrowDown}",
    "{Ctrl+ArrowDown}",
    "{Escape}",
  ]);
  add("Pointer: ListBox click acts when nothing is selected", list({ act: true }), [
    "@click:option:bravo",
    "{Space}",
    "@click:option:charlie",
    "@click:option:bravo",
    "@click:option:charlie",
  ]);
  add(
    "ListBox: ends and a disabled item",
    (log) =>
      h(
        ListBox,
        {
          "aria-label": "l",
          selectionMode: "single",
          disabledKeys: ["bravo"],
          onSelectionChange: sel(log, "sel"),
        },
        ...options(),
      ),
    [
      "@focus-first",
      "{ArrowDown}",
      "{ArrowUp}",
      "{ArrowUp}",
      "{End}",
      "{ArrowDown}",
      "@click:option:bravo",
    ],
  );
  add(
    "Menu: ends, a disabled item, hover",
    (log) =>
      h(
        MenuTrigger,
        { onOpenChange: (o) => log.push(`open:${o}`) },
        h(Button, null, "Actions"),
        h(
          Popover,
          null,
          h(
            Menu,
            { disabledKeys: ["bravo"], onAction: (k) => log.push(`action:${k}`) },
            ...items.map((n) => h(MenuItem, { key: n, id: n }, n)),
          ),
        ),
      ),
    [
      "@focus-first",
      "{Enter}",
      "{ArrowDown}",
      "{End}",
      "{ArrowDown}",
      "{ArrowUp}",
      "@hover:menuitem:charlie",
      "{ArrowDown}",
      "@click:menuitem:bravo",
      "@clickcorner",
    ],
  );
  add("Select: pointer and outside press", select, [
    "@click:button:s",
    "@click:option:charlie",
    "@click:button:s",
    "@clickcorner",
    "@click:button:s",
    "@click:button:s",
  ]);
  add(
    "Dialog: outside press, not dismissable",
    (log) =>
      h(
        DialogTrigger,
        { onOpenChange: (o) => log.push(`open:${o}`) },
        h(Button, null, "Open"),
        h(
          Modal,
          null,
          h(Dialog, null, h(Heading, { slot: "title" }, "Title"), h(Button, null, "one")),
        ),
      ),
    ["@click:button:Open", "@clickcorner", "{Escape}"],
  );
  add(
    "Dialog: outside press, isDismissable",
    (log) =>
      h(
        DialogTrigger,
        { onOpenChange: (o) => log.push(`open:${o}`) },
        h(Button, null, "Open"),
        h(
          Modal,
          { isDismissable: true },
          h(Dialog, null, h(Heading, { slot: "title" }, "Title"), h(Button, null, "one")),
        ),
      ),
    ["@click:button:Open", "@clickcorner"],
  );
  add(
    "Tabs: manual activation and a disabled tab",
    (log) =>
      h(
        Tabs,
        {
          keyboardActivation: "manual",
          disabledKeys: ["bravo"],
          onSelectionChange: (k) => log.push(`tab:${k}`),
        },
        h(
          TabList,
          { "aria-label": "t" },
          ...items.slice(0, 4).map((n) => h(Tab, { key: n, id: n }, n)),
        ),
        ...items.slice(0, 4).map((n) => h(TabPanel, { key: n, id: n }, `panel ${n}`)),
      ),
    ["@focus-first", "{ArrowRight}", "{Enter}", "{ArrowRight}", "{Space}", "@click:tab:bravo"],
  );
  add(
    "RadioGroup: a disabled radio",
    (log) =>
      h(
        RadioGroup,
        { "aria-label": "r", onChange: (v) => log.push(`value:${v}`) },
        ...items
          .slice(0, 3)
          .map((n) => h(Radio, { key: n, value: n, isDisabled: n === "bravo" }, n)),
      ),
    ["@focus-first", "{ArrowDown}", "{ArrowDown}", "@click:radio:bravo", "@click:radio:charlie"],
  );
  add("Pointer: Table row click and header", table("multiple"), [
    "@click:row:bob",
    "@click:row:ann",
    "@click:columnheader:Name",
    "@click:row:bob",
  ]);
  add("ListBox multiple: Shift+End and Ctrl+Shift+End", list({}), [
    "@focus-first",
    "{ArrowDown}",
    "{Space}",
    "{Shift+End}",
    "{Escape}",
    "{Home}{Space}",
    "{Ctrl+Shift+End}",
  ]);
  add(
    "ToggleButtonGroup: multiple, vertical",
    (log) =>
      h(
        ToggleButtonGroup,
        {
          "aria-label": "g",
          selectionMode: "multiple",
          orientation: "vertical",
          onSelectionChange: sel(log, "sel"),
        },
        ...items.slice(0, 3).map((n) => h(ToggleButton, { key: n, id: n }, n)),
      ),
    ["@focus-first", "{Space}", "{ArrowDown}", "{Space}"],
  );
  add("Table: reach the header through a cell", table(null), [
    "@focus-first",
    "{ArrowRight}",
    "{ArrowUp}",
    "{Enter}",
    "{ArrowRight}",
    "{Enter}",
    "{ArrowDown}",
  ]);
}
