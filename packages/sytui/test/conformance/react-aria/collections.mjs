export function listScenarios(kit) {
  const { S, h, add, col, sel, items, options } = kit;
  const { Tabs, TabList, Tab, TabPanel, ListBox, Menu, MenuItem, MenuTrigger, Button, Popover } = S;
  add(
    "Tabs",
    (log) =>
      h(
        Tabs,
        { onSelectionChange: (k) => log.push(`tab:${k}`) },
        h(
          TabList,
          { "aria-label": "t" },
          ...items.slice(0, 4).map((n) => h(Tab, { key: n, id: n }, n)),
        ),
        ...items.slice(0, 4).map((n) => h(TabPanel, { key: n, id: n }, `panel ${n}`)),
      ),
    [
      "@focus-first",
      "{ArrowRight}",
      "{ArrowRight}",
      "{End}",
      "{ArrowRight}",
      "{Home}",
      "{ArrowLeft}",
      "{ArrowDown}",
      "@click:tab:bravo",
      "{Tab}",
    ],
  );

  add(
    "ListBox single + action",
    (log) =>
      h(
        ListBox,
        {
          "aria-label": "l",
          selectionMode: "single",
          onSelectionChange: sel(log, "sel"),
          onAction: (k) => log.push(`action:${k}`),
        },
        ...options(),
      ),
    [
      "@focus-first",
      "{ArrowDown}{ArrowDown}",
      "{Space}",
      "{Enter}",
      "{Enter}",
      "{End}",
      "{Space}",
      "{Home}{Space}",
      "{ArrowUp}",
      "{Space}",
      "{PageDown}",
      "{Escape}",
    ],
  );

  add(
    "ListBox single, no action",
    (log) =>
      h(
        ListBox,
        { "aria-label": "l", selectionMode: "single", onSelectionChange: sel(log, "sel") },
        ...options(),
      ),
    [
      "@focus-first",
      "{ArrowDown}",
      "{Enter}",
      "{Enter}",
      "{Space}",
      "{ArrowDown}{Space}",
      "{Escape}",
    ],
  );

  add(
    "ListBox typeahead",
    (log) =>
      h(
        ListBox,
        { "aria-label": "l", selectionMode: "single", onSelectionChange: sel(log, "sel") },
        ...options(),
      ),
    [
      "@focus-first",
      "d",
      "{Space}",
      "@wait:1300",
      "{Space}",
      "c",
      "h",
      "@wait:1300",
      "e",
      "{Enter}",
    ],
  );

  add(
    "ListBox multiple",
    (log) =>
      h(
        ListBox,
        { "aria-label": "l", selectionMode: "multiple", onSelectionChange: sel(log, "sel") },
        ...options(),
      ),
    [
      "@focus-first",
      "{Space}",
      "{ArrowDown}{Space}",
      "{Shift+ArrowDown}",
      "{Ctrl+a}",
      "{Escape}",
      "{Shift+End}",
      "@click:option:alpha",
      "@click:option:alpha",
    ],
  );

  add(
    "Menu",
    (log) =>
      h(
        "div",
        col,
        h(
          MenuTrigger,
          { onOpenChange: (o) => log.push(`open:${o}`) },
          h(Button, null, "Actions"),
          h(
            Popover,
            null,
            h(
              Menu,
              { onAction: (k) => log.push(`action:${k}`) },
              ...items.map((n) => h(MenuItem, { key: n, id: n }, n)),
            ),
          ),
        ),
        h(Button, { onPress: () => log.push("next") }, "next"),
      ),
    [
      "@focus-first",
      "{Enter}",
      "{ArrowDown}",
      "{Enter}",
      "{Space}",
      "{End}",
      "{Enter}",
      "{ArrowDown}",
      "c",
      "{Enter}",
      "{ArrowUp}",
      "{Escape}",
      "{ArrowDown}",
      "{Tab}",
      "{Space}",
    ],
  );

  add(
    "Menu: Shift+Tab while open",
    (log) =>
      h(
        "div",
        col,
        h(Button, { onPress: () => log.push("prev") }, "prev"),
        h(
          MenuTrigger,
          { onOpenChange: (o) => log.push(`open:${o}`) },
          h(Button, null, "Actions"),
          h(
            Popover,
            null,
            h(
              Menu,
              { onAction: (k) => log.push(`action:${k}`) },
              ...items.map((n) => h(MenuItem, { key: n, id: n }, n)),
            ),
          ),
        ),
      ),
    ["@focus-first", "{Tab}", "{Enter}", "{Shift+Tab}", "{Space}"],
  );

  add(
    "Menu: pointer",
    (log) =>
      h(
        "div",
        col,
        h(
          MenuTrigger,
          { onOpenChange: (o) => log.push(`open:${o}`) },
          h(Button, null, "Actions"),
          h(
            Popover,
            null,
            h(
              Menu,
              { onAction: (k) => log.push(`action:${k}`) },
              ...items.map((n) => h(MenuItem, { key: n, id: n }, n)),
            ),
          ),
        ),
        h(Button, { onPress: () => log.push("next") }, "next"),
      ),
    [
      "@click:button:Actions",
      "@click:menuitem:charlie",
      "@click:button:Actions",
      "@click:button:Actions",
    ],
  );
}
