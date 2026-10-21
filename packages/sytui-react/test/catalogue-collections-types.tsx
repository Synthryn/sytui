import * as UI from "@sytui/react";
import type { UIKey } from "@sytui/jsx";

const items = [{ id: "entry", label: "Entry" }] as const;
const inspection = { legend: [], layers: [], truncated: false } as const;
const select: UI.CollectionSelectionHandler = (id, context) => {
  const identity: UIKey = id;
  const command: string = context.commandId;
  void identity;
  void command;
};
export const validCollections = (
  <>
    <UI.List items={items} onSelect={select} />
    <UI.Menu
      items={[{ id: "parent", submenu: [{ ...items[0], content: <text>Menu</text> }] }]}
      onSelect={select}
    />
    <UI.Select items={[{ ...items[0], content: <text>Option</text> }]} onSelect={select} />
    <UI.Combobox items={items} onSelect={select} />
    <UI.ContextMenu items={items} onSelect={select} />
    <UI.CommandPalette items={items} onSelect={select} />
    <UI.Tabs items={[{ ...items[0], panel: <text>Panel</text> }]} onSelect={select} />
    <UI.Table
      columns={[{ id: "name", label: "Name" }]}
      rows={[
        { id: "entry", cells: [<text key="cell">Cell</text>, { content: <text>Rich cell</text> }] },
      ]}
      onSelect={select}
    />
    <UI.DataGridColumnHeader column={{ id: "name", label: "Name" }} />
    <UI.Tree items={[{ ...items[0], icon: <text>+</text>, children: items }]} onSelect={select} />
    <UI.Accordion items={[{ ...items[0], content: <text>Disclosure</text> }]} onSelect={select} />
    <UI.Keymap items={items} />
    <UI.WhichKey inspection={inspection} />
    <UI.SegmentedControl items={items} onSelect={select} />
    <UI.RadioGroup items={items} onSelect={select} />
    <UI.Pagination page={1} pageCount={10} />
  </>
);

const extra = { stray: true };
const listSpread = { items, stray: true };
// @ts-expect-error Variable spreads reject known extra properties.
<UI.List {...listSpread} />;
// @ts-expect-error Extra-only variable spreads are rejected.
<UI.List items={items} {...extra} />;
// @ts-expect-error Select has no item-type generic; inferred spreads remain exact.
<UI.Select {...listSpread} />;
const tableSpread = { columns: [], rows: [], stray: true };
// @ts-expect-error Table has no item-type generic; inferred spreads remain exact.
<UI.Table {...tableSpread} />;
// @ts-expect-error Unknown menu prop.
<UI.Menu items={items} stray />;
// @ts-expect-error Unknown select prop.
<UI.Select items={items} stray />;
// @ts-expect-error Unknown combobox prop.
<UI.Combobox items={items} stray />;
// @ts-expect-error Unknown context menu prop.
<UI.ContextMenu items={items} stray />;
// @ts-expect-error Unknown command palette prop.
<UI.CommandPalette items={items} stray />;
// @ts-expect-error Unknown tabs prop.
<UI.Tabs items={items} stray />;
// @ts-expect-error Unknown table prop.
<UI.Table columns={[]} rows={[]} stray />;
// @ts-expect-error Unknown column header prop.
<UI.DataGridColumnHeader column={{ id: "name", label: "Name" }} stray />;
// @ts-expect-error Unknown tree prop.
<UI.Tree items={items} stray />;
// @ts-expect-error Unknown accordion prop.
<UI.Accordion items={[]} stray />;
// @ts-expect-error Unknown keymap prop.
<UI.Keymap stray />;
// @ts-expect-error Unknown which-key prop.
<UI.WhichKey inspection={inspection} stray />;
// @ts-expect-error Unknown segmented control prop.
<UI.SegmentedControl items={items} stray />;
// @ts-expect-error Unknown radio group prop.
<UI.RadioGroup items={items} stray />;
// @ts-expect-error Unknown pagination prop.
<UI.Pagination page={1} pageCount={10} stray />;
const browserSelect = (event: { target: string }): void => {
  void event;
};
// @ts-expect-error Selection identities are UIKey, not browser events.
<UI.List items={items} onSelect={browserSelect} />;
// @ts-expect-error Native required item data remains required.
<UI.List />;
// @ts-expect-error Accordion content remains required.
<UI.Accordion items={items} />;
// @ts-expect-error Direct calls reject extra-only props.
UI.Menu({ items, ...extra });
