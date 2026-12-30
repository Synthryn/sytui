export function groupScenarios(kit) {
  const { S, h, add, col, items } = kit;
  const { CheckboxGroup, Checkbox, ToggleButton, Breadcrumbs, Breadcrumb, Link } = S;
  // ---- E7 checkbox group, toggle button
  const cg =
    (props, each = {}) =>
    (log) =>
      h(
        CheckboxGroup,
        { "aria-label": "cg", onChange: (v) => log.push(`values:${[...v].join("+")}`), ...props },
        ...items.slice(0, 3).map((n) => h(Checkbox, { key: n, value: n, ...each[n] }, n)),
      );
  add(
    "CheckboxGroup: disabled item",
    cg({ defaultValue: ["bravo"] }, { bravo: { isDisabled: true } }),
    ["@focus:checkbox:alpha", "{Space}", "{Tab}", "{Space}", "@click:checkbox:bravo"],
  );
  add("CheckboxGroup: read-only", cg({ isReadOnly: true, defaultValue: ["alpha"] }), [
    "@focus:checkbox:alpha",
    "{Space}",
    "@click:checkbox:bravo",
  ]);
  add("CheckboxGroup: disabled", cg({ isDisabled: true, defaultValue: ["alpha"] }), [
    "@click:checkbox:bravo",
  ]);
  add(
    "ToggleButton",
    (log) =>
      h(
        "div",
        col,
        h(ToggleButton, { onChange: (v) => log.push(`on:${v}`) }, "bold"),
        h(ToggleButton, { isDisabled: true, defaultSelected: true }, "italic"),
        h(ToggleButton, { isSelected: false, onChange: (v) => log.push(`ctl:${v}`) }, "fixed"),
      ),
    [
      "@focus:button:bold",
      "{Space}",
      "{Enter}",
      "{Tab}",
      "{Space}",
      "@click:button:bold",
      "@click:button:italic",
    ],
  );

  // ---- E8
  add(
    "Breadcrumbs",
    (log) =>
      h(
        Breadcrumbs,
        { onAction: (k) => log.push(`go:${k}`) },
        ...items.slice(0, 3).map((n) => h(Breadcrumb, { key: n, id: n }, h(Link, null, n))),
      ),
    [
      "@focus:link:alpha",
      "{Enter}",
      "{Tab}",
      "{Enter}",
      "{Tab}",
      "@click:link:charlie",
      "@click:link:alpha",
    ],
  );
}

export function tagScenarios(kit) {
  const { S, h, add, items, col, sel, React } = kit;
  const { TagGroup, TagList, Tag, Button } = S;
  // ---- E9 tag group
  const Tags = ({ log, start = items, group = {}, disabled = [] }) => {
    const [list, set] = React.useState(start);
    return h(
      "div",
      col,
      h(
        TagGroup,
        {
          "aria-label": "tags",
          onSelectionChange: sel(log, "sel"),
          onRemove: (k) => {
            log.push(`remove:${[...k].join("+")}`);
            set((l) => l.filter((x) => !k.has(x)));
          },
          ...group,
        },
        h(
          TagList,
          { renderEmptyState: () => "no tags" },
          ...list.map((n) =>
            h(
              Tag,
              { key: n, id: n, textValue: n, isDisabled: disabled.includes(n) },
              n,
              h(Button, { slot: "remove", "aria-label": `x ${n}` }, "x"),
            ),
          ),
        ),
      ),
      h(Button, null, "after"),
    );
  };
  add("TagGroup: arrows and wrap", (log) => h(Tags, { log }), [
    "@focus-first",
    "{ArrowRight}",
    "{ArrowLeft}",
    "{ArrowLeft}",
    "{ArrowRight}",
    "{End}",
    "{Home}",
    "{ArrowDown}",
    "{ArrowUp}",
    "{Tab}",
  ]);
  add("TagGroup: remove with keys", (log) => h(Tags, { log }), [
    "@focus-first",
    "{ArrowRight}",
    "{Delete}",
    "{Backspace}",
    "{End}",
    "{Delete}",
    "{Delete}",
    "{Delete}",
    "{Tab}",
  ]);
  add(
    "TagGroup: remove selected with the key",
    (log) => h(Tags, { log, group: { selectionMode: "multiple" } }),
    ["@focus-first", "{Space}", "{ArrowRight}", "{ArrowRight}", "{Space}", "{Delete}"],
  );
  add(
    "TagGroup: remove button on a selected tag",
    (log) =>
      h(Tags, {
        log,
        group: { selectionMode: "multiple", defaultSelectedKeys: ["alpha", "charlie"] },
      }),
    ["@click:button:x charlie"],
  );
  add(
    "TagGroup: remove button on an unselected tag",
    (log) =>
      h(Tags, {
        log,
        group: { selectionMode: "multiple", defaultSelectedKeys: ["alpha", "charlie"] },
      }),
    ["@click:button:x bravo"],
  );
  add(
    "TagGroup: disabled tag",
    (log) => h(Tags, { log, disabled: ["bravo"], group: { selectionMode: "multiple" } }),
    ["@focus-first", "{ArrowRight}", "{Delete}", "{Ctrl+a}", "@click:button:x bravo"],
  );
  add(
    "TagGroup: range, select all, type-ahead",
    (log) => h(Tags, { log, group: { selectionMode: "multiple" } }),
    [
      "@focus-first",
      "{Space}",
      "{Shift+ArrowRight}",
      "{Shift+ArrowRight}",
      "{Shift+ArrowLeft}",
      "{Escape}",
      "{Ctrl+a}",
      "{Delete}",
      "@wait:200",
    ],
  );
  add("TagGroup: type-ahead", (log) => h(Tags, { log }), ["@focus-first", "d"]);
  add("TagGroup: empty", (log) => h(Tags, { log, start: [] }), ["@focus-first", "{Tab}"]);
}
