# Kit components

The kit is a set of composed, opinionated components exported from
`@sytui/react`. Each one is built from catalogue primitives (`Row`, `Column`,
`Button`, `Text`, `Icon`, `Divider`), so it lays out, focuses and hit-tests like
any hand-written composition. Reach for the kit for the recurring chrome of an
application (navigation, search, footers, steppers); reach for the
[catalogue](ui.md) for everything else.

```tsx
import { run } from "sytui";
import { Column, Chip, NavList, SearchField, StatusLine, useApp, useAction } from "@sytui/react";

function App() {
  const app = useApp();
  useAction("app.quit", () => app.exit());
  return (
    <Column className="gap-1 p-1">
      <SearchField placeholder="Search" keys={["Ctrl", "K"]} commandId="search.open" />
      <NavList
        selectedId="inbox"
        items={[
          { id: "inbox", label: "Inbox", icon: "mail", iconFallback: "@", count: 4 },
          { id: "files", label: "Files", badge: <Chip label="new" tone="accent" size="sm" /> },
        ]}
      />
      <StatusLine columns={40} left={["SyTUI"]} right={["esc"]} />
    </Column>
  );
}

await run(<App />).waitUntilExit();
```

## Behavior shared by every kit component

- **Commands, not callbacks.** Interactive parts take a `commandId` (or a
  `...CommandId` prop). Register the handler with `useAction(commandId, handler)`
  or the `actions` option of `run`; the kit never owns your state. Each prop has a
  default id such as `nav.select`; give every instance its own id when two share a
  screen.
- **Controlled.** `selected`, `selectedId`, `pressed`, `value` and `current` come
  from your state.
- **Semantic.** Roles, names and selected/checked state reach the semantic tree,
  so keyboard focus, pointer hits and tests work through `getByRole`.
- **Route-aware.** Icons paint as vectors on a Kitty graphics route and as the
  supplied text on a cell route; `ascii` switches decorative glyphs (`×`, `✓`,
  `◉`) to ASCII. Layout is identical on both routes. See
  [Terminal routes](../concepts/terminal-model.md#terminal-routes).

## Customizing a kit component

Every component accepts `id`, `className` and `style` for its root surface, and
`partStyles` for named inner parts. `partStyles` has the same shape as the
catalogue components' `partStyles`: a part name maps to `{ className, style }`.

```tsx
import { Chip } from "@sytui/react";

<Chip
  label="beta"
  tone="accent"
  className="px-2"
  partStyles={{
    label: { className: "bold" },
    remove: { className: "fg-danger" },
  }}
  removeCommandId="tags.remove"
/>;
```

Resolution order for one part: the component's default utilities, then the
override's `className`; the override's typed `style` beats the surrounding
`style`, and `layout`, `paint` and `interaction` merge one level deep. On the
root part, the `className` prop is applied after the defaults and the `partStyles`
override after that. An unknown part name is a type error.

Each component also exports a `…Variants` function (`chipVariants`,
`navItemVariants`, `actionBarVariants`, …) that returns its default utilities per
part. Use it to build a look-alike from your own primitives without
re-deriving the defaults. See
[Component customization](../concepts/component-customization.md) for the
override layers of the catalogue.

## Components

| Component                                   | Purpose                                                | Parts                                                  |
| ------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------ |
| [`GlyphIcon`](#glyphicon)                   | Vector icon with a text cell fallback                  | `root`, `fallback`                                     |
| [`Chip`](#chip)                             | Tinted pill for tags and filters, optionally removable | `root`, `icon`, `label`, `remove`                      |
| [`NavItem`/`NavList`](#navitem-and-navlist) | Sidebar rows with a selection marker                   | `root`, `marker`, `icon`, `label`, `trailing`          |
| [`SearchField`](#searchfield)               | Input-looking button that opens search                 | `root`, `icon`, `placeholder`, `keys`                  |
| [`ActionBar`](#actionbar)                   | Footer under a rule: content left, actions right       | `root`, `rule`, `bar`, `start`, `end`, `action`        |
| [`Steps`](#steps)                           | Numbered progress pills for a multi-step flow          | `root`, `done`, `current`, `upcoming`                  |
| [`StatusLine`](#statusline)                 | One-row status with priority-based truncation          | `root`, `left`, `right`, `segment`, `separator`        |
| [`Kbd`](#kbd)                               | Keycaps                                                | `root`, `key`                                          |
| [`Stepper`](#stepper)                       | Bordered `[−] 28 [+]` number control                   | `root`, `decrement`, `value`, `increment`              |
| [`SwatchGroup`](#swatchgroup)               | Selectable colour tiles with an optional custom tile   | `root`, `swatch`, `custom`                             |
| [`RadioCard`](#radiocard)                   | Whole-card radio option with a description and preview | `root`, `indicator`, `title`, `description`, `content` |
| [`Toggle`](#toggle)                         | Two-state button                                       | `root`, `content`                                      |

### GlyphIcon

A bundled vector icon (`name`) that paints on graphics routes and draws
`fallback` text on cell routes in the same cells (two columns per row of
`size`). `label` is the accessible name; any text is accepted and reduced to the
engine's 1 to 32 printable ASCII characters by `safeIconLabel`.

```tsx
<GlyphIcon name="search" fallback="/" label="search" className="fg-focus" />
```

### Chip

`label`, `tone` (`default`, `accent`, `success`, `warning`, `danger`), `size`
(`sm`, `md`), a leading `icon` node, and `removeCommandId` to add a remove
button (`removeLabel` names it; `ascii` draws `x`).

### NavItem and NavList

`NavItem` is one row: `label`, `selected`, `icon`/`iconFallback`, `count`, a
`badge` node and `commandId` (default `nav.select`). The selected row is raised
and carries the theme's selection marker (`>` on ASCII routes). `NavList` maps
`items` (`id`, `label`, `icon`, `count`, `badge`, `disabled`, per-row
`commandId`) to rows; the caller owns `selectedId`. Row ids derive from the
list `id`, so a list with an `id` has stable, addressable rows.

### SearchField

A button styled as an input: `placeholder`, `keys` shown as a `Kbd`, and the
`commandId` (default `search.open`) that opens your palette or search view. It is
not a text input; combine it with `CommandPalette` or `Combobox`.

### ActionBar

A footer under a rule. `start` and `end` take any node; `actions` are
right-aligned buttons (`variant`: `ghost`, `secondary`, `primary`, with the
primary action last). `columns` sets the rule width, defaulting to the viewport.

### Steps

`steps` and a zero-based `current`: earlier steps show `✓` (or `x` with
`ascii`), the rest show two-digit numbers. Each pill carries an accessible
`Step n of m: label (state)` name. Parts are named by state (`done`, `current`,
`upcoming`).

### StatusLine

`left` and `right` hold strings, nodes, or `StatusLineSegment` objects with
`priority`, `minWidth`, `shrink` and `width`. With `columns`, segments shrink
with an ellipsis and then drop, lowest priority first, so important segments
survive; the right side keeps its width while the left truncates. Without
`columns` only the left side truncates. `separator` defaults to `•` (`-` with
`ascii`).

```tsx
<StatusLine
  columns={48}
  left={["SyTUI", { content: "context 90%", priority: 10, minWidth: 11 }]}
  right={[
    { content: "Usage unavailable", priority: 1 },
    { content: "esc", priority: 5 },
  ]}
/>
```

### Kbd

`keys` renders one keycap per entry; `size` is `sm` or `md`.

### Stepper

`value`, optional `min` and `max` (the matching button disables at the bound),
`label` (extended to `decrease <label>` and `increase <label>`), and
`decrementCommandId`/`incrementCommandId`. The caller owns the value.

### SwatchGroup

`items` (`id`, `color` — any colour the style system accepts —, `label`,
optional `commandId`), `selectedId`, and `customCommandId` to add a trailing `+`
tile. Swatches are exposed as radios.

### RadioCard

A whole-card radio: `label`, `description`, `selected`, `commandId`, and
`children` for a preview under the title. Group several in a `Row` and own the
selection yourself.

### Toggle

A two-state button: `pressed` is exposed as selected state; `variant` is
`default` or `outline`. Children replace the label text.

## Related

- [`sytui` facade](facade.md) for `run`, `useApp`, `useClipboard` and
  `useCapabilities`.
- [Component customization](../concepts/component-customization.md) for
  `partStyles` on catalogue components.
- The `examples/sytui-showcase` gallery renders every kit component.
