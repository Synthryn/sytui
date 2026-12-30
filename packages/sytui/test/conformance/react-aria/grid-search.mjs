export function gridScenarios(kit) {
  const { S, h, add, items, col, sel, React } = kit;
  const { GridList, GridListItem, Button } = S;
  // ---- E9 grid list
  const grid =
    (props = {}, disabled = []) =>
    (log) =>
      h(
        "div",
        col,
        h(
          GridList,
          {
            "aria-label": "g",
            selectionMode: "multiple",
            onSelectionChange: sel(log, "sel"),
            renderEmptyState: () => "nothing",
            ...props,
          },
          ...(props.none ? [] : items).map((n) =>
            h(GridListItem, { key: n, id: n, textValue: n, isDisabled: disabled.includes(n) }, n),
          ),
        ),
        h(Button, null, "after"),
      );
  add("GridList: Shift range", grid(), [
    "@focus-first",
    "{ArrowDown}",
    "{Space}",
    "{Shift+ArrowDown}",
    "{Shift+ArrowDown}",
    "{Shift+ArrowUp}",
    "{Shift+End}",
    "{Shift+Home}",
    "{Escape}",
  ]);
  add("GridList: Shift range over a disabled row", grid({}, ["charlie"]), [
    "@focus-first",
    "{ArrowDown}",
    "{Space}",
    "{Shift+ArrowDown}",
    "{Shift+ArrowDown}",
    "{Ctrl+a}",
  ]);
  add("GridList: Shift+Space", grid(), [
    "@focus-first",
    "{Space}",
    "{ArrowDown}{ArrowDown}",
    "{Shift+Space}",
  ]);
  add("GridList: select all and clear", grid(), [
    "@focus-first",
    "{Ctrl+a}",
    "{Space}",
    "{Ctrl+a}",
    "{Escape}",
  ]);
  add(
    "GridList: disallowEmptySelection",
    grid({ disallowEmptySelection: true, defaultSelectedKeys: ["alpha"] }),
    ["@focus-first", "{Space}", "{Escape}"],
  );
  add("GridList: replace mode", grid({ selectionBehavior: "replace" }), [
    "@focus-first",
    "{ArrowDown}",
    "{Shift+ArrowDown}",
    "{Ctrl+ArrowDown}",
    "{Ctrl+Space}",
    "{ArrowUp}",
  ]);
  add("GridList: type-ahead", grid(), [
    "@focus-first",
    "d",
    "@wait:1300",
    "e",
    "@wait:1300",
    "c",
    "h",
  ]);
  add("GridList: empty", grid({ none: true }), ["@focus-first", "{Tab}"]);
  const Rows = ({ log }) => {
    const [list, set] = React.useState(items);
    return h(
      "div",
      col,
      h(
        GridList,
        { "aria-label": "g", onKeyDown: undefined },
        ...list.map((n) =>
          h(
            GridListItem,
            { key: n, id: n, textValue: n },
            n,
            h(
              Button,
              {
                "aria-label": `del ${n}`,
                onPress: () => {
                  log.push(`del:${n}`);
                  set((l) => l.filter((x) => x !== n));
                },
              },
              "x",
            ),
          ),
        ),
      ),
      h(Button, null, "after"),
    );
  };
  add("GridList: remove the focused row with its button", (log) => h(Rows, { log }), [
    "@focus-first",
    "{ArrowDown}",
    "{ArrowRight}",
    "{Enter}",
    "{ArrowDown}",
    "{Tab}",
  ]);
}

export function searchScenarios(kit) {
  const { S, h, add, col, submit, send } = kit;
  const { SearchField, Input, Button, Form } = S;
  // ---- E9 search field
  const search = (props) => (log) =>
    h(
      "div",
      col,
      h(
        SearchField,
        {
          "aria-label": "q",
          onChange: (v) => log.push(`change:${v}`),
          onSubmit: (v) => log.push(`submit:${v}`),
          onClear: () => log.push("clear"),
          ...props,
        },
        h(Input),
        h(Button, null, "x"),
      ),
      h(Button, null, "after"),
    );
  add("SearchField: keys", search({}), [
    "@focus:searchbox:q",
    "ab",
    "{Enter}",
    "{Escape}",
    "{Escape}",
    "{Enter}",
    "{Tab}",
  ]);
  add("SearchField: clear button", search({ defaultValue: "abc" }), [
    "@click:button:Clear search",
    "@click:button:Clear search",
  ]);
  add("SearchField: read-only", search({ defaultValue: "abc", isReadOnly: true }), [
    "@focus:searchbox:q",
    "{Enter}",
    "{Escape}",
    "x",
  ]);
  add(
    "SearchField in a Form, with onSubmit",
    (log) =>
      h(
        Form,
        { onSubmit: submit(log) },
        h(
          SearchField,
          { "aria-label": "q", name: "q", onSubmit: (v) => log.push(`search:${v}`) },
          h(Input),
        ),
        send,
      ),
    ["@focus:searchbox:q", "ab", "{Enter}"],
  );
  add(
    "SearchField in a Form, no onSubmit",
    (log) =>
      h(
        Form,
        { onSubmit: submit(log) },
        h(SearchField, { "aria-label": "q", name: "q" }, h(Input)),
        send,
      ),
    ["@focus:searchbox:q", "ab", "{Enter}"],
  );
}
