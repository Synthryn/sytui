# Menu

<!-- Generated from menu.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Actions. To see it live, run `npm run showcase` and open **Menu**.

A list of commands that runs an item's action or selects it, then closes. Put it in a Popover under a MenuTrigger; it is one Tab stop and the arrow keys and typing move focus.

## Example

```tsx
const Demo = () => (
  <MenuTrigger>
    <Button>Edit</Button>
    <Popover>
      <Menu aria-label="Edit">
        <MenuItem id="cut">Cut</MenuItem>
        <MenuItem id="copy">Copy</MenuItem>
        <MenuItem id="paste" isDisabled>
          Paste
        </MenuItem>
      </Menu>
    </Popover>
  </MenuTrigger>
);
```

### Selection

```tsx
const Selection = () => (
  <Menu aria-label="Edit" selectionMode="single" defaultSelectedKeys={["copy"]}>
    <MenuItem id="cut">Cut</MenuItem>
    <MenuItem id="copy">Copy</MenuItem>
    <MenuItem id="paste" isDisabled>
      Paste
    </MenuItem>
  </Menu>
);
```

### Empty

```tsx
const Empty = () => (
  <Menu aria-label="Results" renderEmptyState={() => "Nothing to do"}>
    {[]}
  </Menu>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `items` | `Iterable<T>` |  | The objects `children` renders as items, when `children` is a function. |
| `dependencies` | `readonly unknown[]` |  | Values the item function reads besides the item; a change rebuilds every item. |
| `onAction` | `(key: Key) => void` |  | Called with the key of an item that is pressed (or Enter, Space) and has an action. |
| `onClose` | `() => void` |  | Called after an item is chosen; a MenuTrigger supplies it to close the menu. |
| `selectionMode` | `"none" \| "single" \| "multiple"` | `"none"` | How many items can be selected. A multiple menu stays open after a choice. |
| `selectedKeys` | `"all" \| Iterable<Key>` |  | The selected keys (controlled). |
| `defaultSelectedKeys` | `"all" \| Iterable<Key>` |  | The initially selected keys (uncontrolled). |
| `onSelectionChange` | `(keys: Selection) => void` |  | Called with the new set of keys, or "all". |
| `disabledKeys` | `Iterable<Key>` |  | Items that cannot be focused, selected or run. |
| `autoFocus` | `boolean \| "first" \| "last"` |  | Focus an item when the menu mounts; a MenuTrigger sets it. |
| `shouldFocusWrap` | `boolean` | `true` | Moving past the last item continues at the first, and the reverse. |
| `renderEmptyState` | `(values) => ReactNode` |  | What to show while there are no items. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (item: T) => ReactNode` |  | MenuItems, MenuSections and SubmenuTriggers; or a function of each of `items`. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isEmpty` | `boolean` | The menu has no items. |
| `isFocused` | `boolean` | Focus is on one of the items. |
| `isFocusWithin` | `boolean` | Focus is inside the menu. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-empty` | The menu has no items. |
| `data-focused` | Focus is on one of the items. |
| `data-focus-within` | Focus is inside the menu. |

## Keyboard

| Key | Action |
| --- | --- |
| ArrowDown / ArrowUp | Moves focus to the next or previous item, wrapping. |
| Home / End | Moves focus to the first or last item. |
| Enter / Space | Runs the item's action or selects it, then closes the menu. |
| A letter | Moves focus to the next item whose text starts with what was typed. |
| ArrowRight / ArrowLeft | Opens a submenu from its item; closes the submenu (mirrored in right-to-left locales). |
| Escape | Closes the innermost menu and returns focus to its trigger or item. |

## Accessibility

- Role: menu
- Accessible name: aria-label, or the trigger that opened it
- Items are menuitems with disabled and expanded (submenu items); in a menu with selectionMode single they are menuitemradio, in multiple menuitemcheckbox, both with checked.

## Anatomy

- `MenuTrigger`: Connects a Button to the Popover and Menu beside it. A press, Enter, ArrowDown or ArrowUp opens the menu and focus returns to the button when it closes.
- `MenuItem`: One command of a Menu. A press or Enter runs its onAction (and the Menu's), or selects it when the Menu has a selectionMode.
- `MenuSection`: A titled group of Menu items. A Header child names it; keyboard navigation crosses sections.
- `SubmenuTrigger`: An item of a Menu that opens a submenu: a MenuItem, then the Popover holding the submenu's Menu. It must be inside a MenuTrigger.

## MenuTrigger

Connects a Button to the Popover and Menu beside it. A press, Enter, ArrowDown or ArrowUp opens the menu and focus returns to the button when it closes.

### Example

```tsx
const Demo = () => (
  <MenuTrigger>
    <Button>Actions</Button>
    <Popover>
      <Menu aria-label="Actions">
        <MenuItem id="rename">Rename</MenuItem>
        <MenuItem id="delete">Delete</MenuItem>
      </Menu>
    </Popover>
  </MenuTrigger>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `isOpen` | `boolean` |  | Whether the menu is open (controlled). |
| `defaultOpen` | `boolean` |  | Whether the menu starts open (uncontrolled). |
| `onOpenChange` | `(isOpen: boolean) => void` |  | Called when the menu opens or closes. |
| `children` | `ReactNode` |  | A Button, then the Popover with the Menu. |

### Keyboard

| Key | Action |
| --- | --- |
| Enter / Space | On the button, opens the menu at its first item. |
| ArrowDown / ArrowUp | On the button, opens the menu at its first or last item. |
| Escape | Closes the menu and focuses the button. |

### Accessibility

- Role: button
- Accessible name: the button's text; the menu is named by the button
- States: expanded
- The button publishes aria-expanded and aria-haspopup="menu".

## MenuItem

One command of a Menu. A press or Enter runs its onAction (and the Menu's), or selects it when the Menu has a selectionMode.

### Example

```tsx
const Demo = () => (
  <Menu aria-label="File" selectionMode="multiple" defaultSelectedKeys={["bold"]}>
    <MenuItem id="bold">{({ isSelected }) => (isSelected ? "✓ Bold" : "  Bold")}</MenuItem>
    <MenuItem id="italic">{({ isSelected }) => (isSelected ? "✓ Italic" : "  Italic")}</MenuItem>
    <MenuItem id="strike" isDisabled>
      {({ isSelected }) => (isSelected ? "✓ Strikethrough" : "  Strikethrough")}
    </MenuItem>
  </Menu>
);
```

#### Reached by Tab from another control

```tsx
const ReachedByTabFromAnotherControl = () => (
  <div className="flex flex-col gap-1">
    <Button>Before</Button>
    <Menu aria-label="Steps">
      <MenuItem id="one">One</MenuItem>
      <MenuItem id="two">Two</MenuItem>
    </Menu>
  </div>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The item's key; unique in the menu. |
| `textValue` | `string` |  | The text typeahead matches; defaults to string children, then aria-label. |
| `aria-label` | `string` |  | The name when the children carry no text. |
| `isDisabled` | `boolean` | `false` | Cannot be focused or run. |
| `onAction` | `() => void` |  | Runs when the item is chosen. |
| `closeOnSelect` | `boolean` |  | Close the menu after this item. Default: unless the menu selects several items. |
| `onHoverStart` | `(event) => void` |  | Called when the pointer enters the item. |
| `onHoverEnd` | `(event) => void` |  | Called when the pointer leaves the item. |
| `onHoverChange` | `(isHovering: boolean) => void` |  | Called when hovering starts or ends. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The item's content. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over the item. |
| `isPressed` | `boolean` | The item is being pressed. |
| `isSelected` | `boolean` | The item is selected. |
| `isFocused` | `boolean` | The item has focus. |
| `isFocusVisible` | `boolean` | The item has keyboard focus. |
| `isDisabled` | `boolean` | The item is disabled. |
| `selectionMode` | `"none" \| "single" \| "multiple"` | The menu's selection mode. |
| `selectionBehavior` | `"toggle" \| "replace"` | The menu's selection behavior. |
| `allowsSelection` | `boolean` | A press selects the item. |
| `hasAction` | `boolean` | A press runs the item's action. |
| `hasSubmenu` | `boolean` | The item opens a submenu. |
| `isOpen` | `boolean` | Its submenu is open. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | The pointer is over the item. |
| `data-pressed` | The item is being pressed. |
| `data-selected` | The item is selected. |
| `data-focused` | The item has focus. |
| `data-focus-visible` | The item has keyboard focus. |
| `data-disabled` | The item is disabled. |

### Keyboard

| Key | Action |
| --- | --- |
| Enter / Space | Runs the action or selects, then closes the menu. |
| ArrowRight | On a submenu item, opens the submenu. |

### Accessibility

- Role: menuitem | menuitemradio | menuitemcheckbox
- Accessible name: its text, or aria-label
- States: checked, disabled, expanded
- menuitemradio in a single-selection menu, menuitemcheckbox in a multiple-selection one.
- In a menu with a selectionMode the item publishes checked: true while it is selected.
- An item with a submenu is expanded or collapsed and carries data-state="open" while the submenu is open.

## MenuSection

A titled group of Menu items. A Header child names it; keyboard navigation crosses sections.

### Example

```tsx
const Demo = () => (
  <Menu aria-label="Edit">
    <MenuSection id="clipboard">
      <Header>Clipboard</Header>
      <MenuItem id="cut">Cut</MenuItem>
      <MenuItem id="copy">Copy</MenuItem>
    </MenuSection>
    <MenuSection id="document">
      <Header>Document</Header>
      <MenuItem id="save">Save</MenuItem>
    </MenuSection>
  </Menu>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The section's key; unique in the menu. |
| `aria-label` | `string` |  | Names the group when it has no Header. |
| `items` | `Iterable<T>` |  | The objects `children` renders as items, when `children` is a function. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (item: T) => ReactNode` |  | A Header first, then MenuItems; or a function of each of `items`. |

### Keyboard

| Key | Action |
| --- | --- |
| ArrowDown / ArrowUp | Moves across section boundaries. |

### Accessibility

- Role: group
- Accessible name: its Header, or aria-label
- The group is labelled by the Header element it contains.

## SubmenuTrigger

An item of a Menu that opens a submenu: a MenuItem, then the Popover holding the submenu's Menu. It must be inside a MenuTrigger.

### Example

```tsx
const Demo = () => (
  <MenuTrigger>
    <Button>File</Button>
    <Popover>
      <Menu aria-label="File">
        <MenuItem id="open">Open</MenuItem>
        <SubmenuTrigger>
          <MenuItem id="export">Export</MenuItem>
          <Popover>
            <Menu aria-label="Export">
              <MenuItem id="pdf">PDF</MenuItem>
              <MenuItem id="png">PNG</MenuItem>
            </Menu>
          </Popover>
        </SubmenuTrigger>
      </Menu>
    </Popover>
  </MenuTrigger>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `children` | `ReactNode` |  | A MenuItem, then the Popover with the submenu's Menu. |

### Keyboard

| Key | Action |
| --- | --- |
| ArrowRight | Opens the submenu at its first item (ArrowLeft in right-to-left locales). |
| Enter / Space | Opens the submenu at its first item. |
| ArrowLeft | In the submenu, closes it and focuses its item (ArrowRight in right-to-left locales). |
| Escape | Closes only the submenu. |

### Accessibility

- Role: menuitem
- Accessible name: the MenuItem's text
- States: expanded
- The item publishes aria-expanded and aria-haspopup="menu"; the submenu is named by the item.
- A press outside any menu closes every level.
