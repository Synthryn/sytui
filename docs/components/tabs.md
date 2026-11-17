# Tabs

<!-- Generated from tabs.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Navigation. To see it live, run `npm run showcase` and open **Tabs**.

A list of tabs and the panel of the selected one. The selected tab is the one Tab stop; the arrow keys move between tabs and, by default, select as they go.

## Example

```tsx
const Demo = () => (
  <Tabs>
    <TabList aria-label="Account">
      <Tab id="profile">Profile</Tab>
      <Tab id="security">Security</Tab>
      <Tab id="billing">Billing</Tab>
    </TabList>
    <TabPanel id="profile">Name, email and avatar</TabPanel>
    <TabPanel id="security">Password and sessions</TabPanel>
    <TabPanel id="billing">Plan and invoices</TabPanel>
  </Tabs>
);
```

### Manual activation

```tsx
const ManualActivation = () => (
  <Tabs keyboardActivation="manual">
    <TabList aria-label="Sections">
      <Tab id="one">One</Tab>
      <Tab id="two">Two</Tab>
    </TabList>
    <TabPanel id="one">First panel</TabPanel>
    <TabPanel id="two">Second panel</TabPanel>
  </Tabs>
);
```

### Vertical with a disabled tab

```tsx
const VerticalWithADisabledTab = () => (
  <Tabs orientation="vertical" disabledKeys={["logs"]}>
    <TabList aria-label="Server">
      <Tab id="status">Status</Tab>
      <Tab id="logs">Logs</Tab>
      <Tab id="config">Config</Tab>
    </TabList>
    <TabPanel id="status">All systems up</TabPanel>
    <TabPanel id="logs">No logs</TabPanel>
    <TabPanel id="config">Two settings</TabPanel>
  </Tabs>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id; the tabs and panels derive theirs from it. |
| `orientation` | `"horizontal" \| "vertical"` | `"horizontal"` | Horizontal puts the tabs above the panel and moves with Left and Right; vertical puts them beside it and moves with Up and Down. |
| `keyboardActivation` | `"automatic" \| "manual"` | `"automatic"` | Automatic selects a tab when it takes focus. Manual only focuses it: Enter, Space or a press selects. |
| `selectedKey` | `Key` |  | The selected tab's key (controlled). |
| `defaultSelectedKey` | `Key` |  | The initially selected tab (uncontrolled); default the first enabled tab. |
| `onSelectionChange` | `(key: Key) => void` |  | Called with the key of the tab that was selected. |
| `disabledKeys` | `Iterable<Key>` |  | Tabs that cannot be focused or selected. |
| `isDisabled` | `boolean` | `false` | Disables every tab: the selection stays visible but nothing can be chosen. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | A TabList and a TabPanel for each tab. |
| `ref` | `Ref<DirectHandle>` |  | The container's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | The layout axis. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-orientation` | The layout axis, horizontal or vertical. |

## Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves focus to the selected tab, then to the panel's content. |
| ArrowRight / ArrowLeft | Moves to the next or previous tab, wrapping; mirrored in right-to-left (horizontal). |
| ArrowDown / ArrowUp | Moves to the next or previous tab, wrapping (vertical). |
| Home / End | Moves to the first or last enabled tab. |
| Enter / Space | Selects the focused tab (manual activation). |

## Accessibility

- Role: tablist
- Accessible name: aria-label or aria-labelledby on the TabList
- States: selected, disabled, orientation
- Each tab is a `tab` that is selected or not; the shown panel is a `tabpanel` named by its tab.
- The tablist publishes its `orientation`; `aria-controls` and `aria-posinset` are carried as props only.
- A Tab has no `href`: a terminal has nowhere to navigate, so selection and `onSelectionChange` do the work.

## Anatomy

- `TabList`: The row or column of tabs inside Tabs: static Tab children, or items with a function child. It owns the keyboard.
- `Tab`: One tab of a TabList. It only describes the tab: its id is the key of the TabPanel it shows and its children are the label.
- `TabPanel`: The content of one tab. It shows while that tab is selected and is not mounted otherwise.

## TabList

The row or column of tabs inside Tabs: static Tab children, or items with a function child. It owns the keyboard.

### Example

```tsx
const Demo = () => (
  <Tabs defaultSelectedKey="files">
    <TabList aria-label="Views">
      <Tab id="files">Files</Tab>
      <Tab id="search">Search</Tab>
    </TabList>
    <TabPanel id="files">3 files</TabPanel>
    <TabPanel id="search">No results</TabPanel>
  </Tabs>
);
```

#### From items

```tsx
const FromItems = () => (
  <Tabs>
    <TabList<{ id: string; title: string }>
      aria-label="Pages"
      items={[
        { id: "home", title: "Home" },
        { id: "docs", title: "Docs" },
      ]}
      children={(item) => <Tab id={item.id}>{item.title}</Tab>}
    />
    <TabPanel>Page content</TabPanel>
  </Tabs>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `items` | `Iterable<T>` |  | The objects a function child turns into tabs. |
| `dependencies` | `readonly unknown[]` |  | Values the function child reads besides the item; a change rebuilds every tab. |
| `aria-label` | `string` |  | Names the tab list. |
| `aria-labelledby` | `string` |  | Id of the element naming the list. |
| `aria-describedby` | `string` |  | Id of an element describing the list. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (item: T) => ReactNode` |  | Tab elements, or a function of each of `items`. |
| `ref` | `Ref<DirectHandle>` |  | The list's host element. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | The layout axis. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-orientation` | The layout axis, horizontal or vertical. |

### Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves focus to the selected tab and out of the list. |
| ArrowRight / ArrowLeft | Moves to the next or previous tab (horizontal). |
| ArrowDown / ArrowUp | Moves to the next or previous tab (vertical). |
| Home / End | Moves to the first or last enabled tab. |
| Typing | Moves to the tab whose text starts with what was typed. |

### Accessibility

- Role: tablist
- Accessible name: aria-label or aria-labelledby
- States: orientation
- A TabList belongs inside Tabs and throws outside it.

## Tab

One tab of a TabList. It only describes the tab: its id is the key of the TabPanel it shows and its children are the label.

### Example

```tsx
const Demo = () => (
  <Tabs orientation="vertical" className="flex flex-col">
    <TabList aria-label="Mode">
      <Tab id="edit">Edit</Tab>
      <Tab id="preview">Preview</Tab>
      <Tab id="history" isDisabled>
        History
      </Tab>
    </TabList>
    <TabPanel id="edit">Compose text</TabPanel>
    <TabPanel id="preview">Rendered text</TabPanel>
    <TabPanel id="history">Past versions</TabPanel>
  </Tabs>
);
```

#### Reached by Tab from another control

```tsx
const ReachedByTabFromAnotherControl = () => (
  <div className="flex flex-col gap-1">
    <Button>Before</Button>
    <Tabs>
      <TabList aria-label="Steps">
        <Tab id="one">One</Tab>
        <Tab id="two">Two</Tab>
      </TabList>
      <TabPanel>Body</TabPanel>
    </Tabs>
  </div>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The tab's key: the id of its TabPanel; unique in the list. |
| `textValue` | `string` |  | The text typeahead matches; defaults to string children, then aria-label. |
| `aria-label` | `string` |  | The name when the children carry no text. |
| `isDisabled` | `boolean` | `false` | The tab cannot be focused or selected. |
| `onHoverStart` | `(event) => void` |  | Called when the pointer enters the tab. |
| `onHoverEnd` | `(event) => void` |  | Called when the pointer leaves the tab. |
| `onHoverChange` | `(isHovering: boolean) => void` |  | Called when hover starts or ends. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The tab's label. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isSelected` | `boolean` | The tab is the selected one. |
| `isHovered` | `boolean` | The pointer is over the tab. |
| `isPressed` | `boolean` | The tab is being pressed. |
| `isFocused` | `boolean` | The tab has focus. |
| `isFocusVisible` | `boolean` | The tab has keyboard focus. |
| `isDisabled` | `boolean` | The tab is disabled. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-selected` | The tab is selected. |
| `data-hovered` | The pointer is over the tab. |
| `data-pressed` | The tab is pressed. |
| `data-focused` | The tab has focus. |
| `data-focus-visible` | The tab has keyboard focus. |
| `data-disabled` | The tab is disabled. |

### Keyboard

| Key | Action |
| --- | --- |
| Enter / Space | Selects the tab (manual activation). |
| Click | Selects the tab and focuses it. |

### Accessibility

- Role: tab
- Accessible name: Its text or aria-label
- States: selected, disabled
- The tab is mounted by its TabList; this element is never mounted itself.

## TabPanel

The content of one tab. It shows while that tab is selected and is not mounted otherwise.

### Example

```tsx
const Demo = () => (
  <Tabs defaultSelectedKey="log">
    <TabList aria-label="Output">
      <Tab id="log">Log</Tab>
      <Tab id="errors">Errors</Tab>
    </TabList>
    <TabPanel id="log">Build finished</TabPanel>
    <TabPanel id="errors">No errors</TabPanel>
  </Tabs>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The id of the Tab this panel belongs to; without it the panel shows for whichever tab is selected. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The panel's content. |
| `ref` | `Ref<DirectHandle>` |  | The panel's host element. |

### Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves from the selected tab into the panel's focusable content. |

### Accessibility

- Role: tabpanel
- Accessible name: The text of its tab
- The panel is named through aria-labelledby on its tab.
- A panel unmounts when its tab is not selected, so its state is not kept.
