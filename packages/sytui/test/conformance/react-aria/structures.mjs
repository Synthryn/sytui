export function treeScenarios(kit) {
  const { S, h, add, col, sel, items } = kit;
  const {
    Tree,
    TreeItem,
    TreeItemContent,
    GridList,
    GridListItem,
    TagGroup,
    TagList,
    Tag,
    NumberField,
    Group,
    Input,
    Button,
    ToggleButton,
    ToggleButtonGroup,
    Toolbar,
  } = S;
  add(
    "Tree",
    (log) =>
      h(
        Tree,
        {
          "aria-label": "t",
          selectionMode: "single",
          onExpandedChange: (k) => log.push(`expanded:${[...k].join("+")}`),
          onSelectionChange: sel(log, "sel"),
          onAction: (k) => log.push(`action:${k}`),
        },
        h(
          TreeItem,
          { id: "src", textValue: "src" },
          h(TreeItemContent, null, "src"),
          h(TreeItem, { id: "a", textValue: "a.ts" }, h(TreeItemContent, null, "a.ts")),
          h(TreeItem, { id: "b", textValue: "b.ts" }, h(TreeItemContent, null, "b.ts")),
        ),
        h(
          TreeItem,
          { id: "docs", textValue: "docs" },
          h(TreeItemContent, null, "docs"),
          h(TreeItem, { id: "c", textValue: "c.md" }, h(TreeItemContent, null, "c.md")),
        ),
      ),
    [
      "@focus-first",
      "{ArrowRight}",
      "{ArrowRight}",
      "{Space}",
      "{ArrowDown}",
      "{Space}",
      "{ArrowLeft}",
      "{Space}",
      "{ArrowLeft}",
      "{ArrowDown}",
      "{Space}",
      "{End}",
      "{Space}",
      "{Home}",
      "{Enter}",
      "{Enter}",
    ],
  );

  add(
    "GridList",
    (log) =>
      h(
        GridList,
        {
          "aria-label": "g",
          selectionMode: "multiple",
          onSelectionChange: sel(log, "sel"),
          onAction: (k) => log.push(`action:${k}`),
        },
        ...items.map((n) => h(GridListItem, { key: n, id: n, textValue: n }, n)),
      ),
    [
      "@focus-first",
      "{Space}",
      "{ArrowDown}",
      "{Space}",
      "{Enter}",
      "{Enter}",
      "{Enter}",
      "{Shift+ArrowDown}",
      "{Ctrl+a}",
      "{Escape}",
      "{Enter}",
    ],
  );

  add(
    "TagGroup",
    (log) =>
      h(
        TagGroup,
        { "aria-label": "tags", onRemove: (k) => log.push(`remove:${[...k].join("+")}`) },
        h(
          TagList,
          null,
          ...items.slice(0, 3).map((n) => h(Tag, { key: n, id: n, textValue: n }, n)),
        ),
      ),
    ["@focus-first", "{ArrowRight}", "{Backspace}", "{Delete}", "{ArrowLeft}", "{Delete}"],
  );

  const number = (log) =>
    h(
      "div",
      col,
      h(
        NumberField,
        {
          "aria-label": "n",
          defaultValue: 5,
          minValue: 0,
          maxValue: 20,
          step: 1,
          onChange: (v) => log.push(`v:${v}`),
        },
        h(
          Group,
          null,
          h(Button, { slot: "decrement" }, "-"),
          h(Input, null),
          h(Button, { slot: "increment" }, "+"),
        ),
      ),
      h(Button, null, "next"),
    );
  add("NumberField", number, [
    "@focus-first",
    "{ArrowUp}",
    "{ArrowUp}",
    "{ArrowDown}",
    "{PageUp}",
    "{PageDown}",
    "{Home}",
    "{End}",
    "@clear",
    "7",
    "{Enter}",
    "@clear",
    "99",
    "{Tab}",
  ]);
  add("NumberField: letters", number, ["@focus-first", "@clear", "abc", "{Enter}", "{Tab}"]);

  add(
    "ToggleButtonGroup",
    (log) =>
      h(
        "div",
        col,
        h(
          ToggleButtonGroup,
          { "aria-label": "g", selectionMode: "single", onSelectionChange: sel(log, "sel") },
          ...items.slice(0, 3).map((n) => h(ToggleButton, { key: n, id: n }, n)),
        ),
        h(Button, { onPress: () => log.push("next") }, "next"),
      ),
    [
      "@focus-first",
      "{Space}",
      "{ArrowRight}",
      "{Space}",
      "{ArrowRight}",
      "{Enter}",
      "{ArrowRight}",
      "{Space}",
      "{Tab}",
      "{Space}",
    ],
  );

  add(
    "Toolbar",
    (log) =>
      h(
        "div",
        col,
        h(
          Toolbar,
          { "aria-label": "tb" },
          ...items
            .slice(0, 3)
            .map((n) => h(Button, { key: n, onPress: () => log.push(`press:${n}`) }, n)),
        ),
        h(Button, { onPress: () => log.push("outside") }, "outside"),
      ),
    [
      "@focus-first",
      "{Space}",
      "{ArrowRight}",
      "{Space}",
      "{ArrowRight}",
      "{ArrowRight}",
      "{Space}",
      "{Home}",
      "{Space}",
      "{End}",
      "{Space}",
      "{Tab}",
      "{Space}",
      "{Shift+Tab}",
      "{Space}",
    ],
  );
}

export function tableScenarios(kit) {
  const { S, h, add, col, table } = kit;
  const { SearchField, Input, Button } = S;
  add("Table: selection and action", table("multiple"), [
    "@focus-first",
    "{Space}",
    "{ArrowDown}",
    "{Space}",
    "{Enter}",
    "{Enter}",
    "{Enter}",
    "{ArrowDown}{End}",
    "{Space}",
    "{Ctrl+a}",
    "{Escape}",
  ]);
  add("Table: reach and sort the header by keyboard", table(null), [
    "@focus-first",
    "{ArrowUp}",
    "{Enter}",
    "{ArrowRight}",
    "{Enter}",
    "{Enter}",
    "{ArrowDown}",
    "{Enter}",
  ]);
  add("Table: sort by pointer", table(null), [
    "@click:columnheader:Name",
    "@click:columnheader:Name",
    "@click:columnheader:Age",
  ]);

  add(
    "SearchField",
    (log) =>
      h(
        SearchField,
        {
          "aria-label": "q",
          onChange: (v) => log.push(`change:${v}`),
          onSubmit: (v) => log.push(`submit:${v}`),
          onClear: () => log.push("clear"),
        },
        h(Input, null),
        h(Button, null, "x"),
      ),
    ["@focus-first", "abc", "{Enter}", "{Escape}", "{Escape}"],
  );

  add(
    "Tab order and disabled",
    (log) =>
      h(
        "div",
        col,
        ...[{ label: "a" }, { label: "b", isDisabled: true }, { label: "c" }].map((props) =>
          h(
            Button,
            {
              key: props.label,
              isDisabled: props.isDisabled,
              onPress: () => log.push(`press:${props.label}`),
            },
            props.label,
          ),
        ),
        h("button", { tabIndex: -1, onClick: () => log.push("press:skip") }, "skip"),
        h("div", { tabIndex: 0, onKeyDown: (e) => log.push(`div:${e.key}`) }, "focusable div"),
        h("a", { href: "#e", onClick: () => log.push("link") }, "link"),
      ),
    [
      "@focus-first",
      "{Space}",
      "{Tab}",
      "{Space}",
      "{Tab}",
      "x",
      "{Tab}",
      "{Enter}",
      "{Tab}",
      "{Shift+Tab}",
      "{Shift+Tab}",
      "{Shift+Tab}",
      "{Shift+Tab}",
      "{Shift+Tab}",
    ],
  );

  add(
    "Initial focus: no Tab, Space",
    (log) =>
      h(
        "div",
        col,
        h(Button, { onPress: () => log.push("first") }, "first"),
        h(Button, { onPress: () => log.push("second") }, "second"),
      ),
    ["{Space}", "{Tab}", "{Space}"],
  );
}
