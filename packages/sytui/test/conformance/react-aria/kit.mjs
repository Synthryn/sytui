const sel = (entries, tag) => (keys) =>
  entries.push(`${tag}:${keys === "all" ? "all" : [...keys].join("+")}`);

// The browser gives a DOM submit event, the terminal gives { data }.
const submit = (entries, then) => (e) => {
  e.preventDefault?.();
  const data = e.data ?? Object.fromEntries(new FormData(e.currentTarget));
  // A list is what `FormData` repeats under one name; `fromEntries` keeps the last of those.
  const pairs = Object.entries(data)
    .map(([k, v]) => [k, Array.isArray(v) ? v.at(-1) : v])
    .filter(([, v]) => typeof v === "string");
  entries.push(
    `submit ${pairs
      .map(([k, v]) => `${k}=${v}`)
      .toSorted()
      .join("&")}`,
  );
  then?.(data);
};

/** What the scenario families build their trees from. */
export function createKit(S, React, log, list) {
  const h = React.createElement;
  const { Button, FieldError, Input, Label, TextField } = S;
  const items = ["alpha", "bravo", "charlie", "delta", "echo"];
  const col = { className: "flex flex-col" };
  const options = () => items.map((n) => h(S.ListBoxItem, { key: n, id: n }, n));
  const select = (entries) =>
    h(
      "div",
      col,
      h(
        S.Select,
        {
          "aria-label": "s",
          onOpenChange: (o) => entries.push(`open:${o}`),
          onSelectionChange: (k) => entries.push(`sel:${k}`),
        },
        h(Button, null, h(S.SelectValue, null)),
        h(S.Popover, null, h(S.ListBox, null, ...options())),
      ),
      h(Button, { onPress: () => entries.push("next") }, "next"),
    );
  const table = (mode) => (entries) =>
    h(
      S.Table,
      {
        "aria-label": "people",
        ...(mode ? { selectionMode: mode } : {}),
        onSelectionChange: sel(entries, "sel"),
        onRowAction: (k) => entries.push(`action:${k}`),
        onSortChange: (d) => entries.push(`sort:${d.column}:${d.direction}`),
      },
      h(
        S.TableHeader,
        null,
        h(S.Column, { id: "name", isRowHeader: true, allowsSorting: true }, "Name"),
        h(S.Column, { id: "age", allowsSorting: true }, "Age"),
      ),
      h(
        S.TableBody,
        null,
        ...[
          ["ann", 31],
          ["bob", 44],
          ["cy", 27],
        ].map(([n, a]) =>
          h(S.Row, { key: n, id: n }, h(S.Cell, null, n), h(S.Cell, null, String(a))),
        ),
      ),
    );
  const field = (name, props, extra = []) =>
    h(
      TextField,
      { key: name, name, ...props },
      h(Label, null, name),
      h(Input),
      ...extra,
      h(FieldError),
    );
  const send = h(Button, { key: "send", type: "submit" }, "send");
  const clear = h(Button, { key: "reset", type: "reset" }, "reset");
  const add = (name, make, steps) => list.push({ name, make: () => make(log), steps });
  return {
    S,
    React,
    h,
    add,
    items,
    col,
    sel,
    options,
    select,
    table,
    submit,
    field,
    send,
    clear,
  };
}
