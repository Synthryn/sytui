# Disclosure

<!-- Generated from disclosure.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Layout. To see it live, run `npm run showcase` and open **Disclosure**.

A trigger and a panel it expands and collapses. The Button with slot trigger toggles the panel with Enter, Space or a press.

## Example

```tsx
const Demo = () => (
  <Disclosure defaultExpanded>
    {({ isExpanded }) => (
      <>
        <Button slot="trigger">{isExpanded ? "▾" : "▸"} Details</Button>
        <DisclosurePanel>Built on Tuesday, 4 files changed</DisclosurePanel>
      </>
    )}
  </Disclosure>
);
```

### Collapsed

```tsx
const CollapsedExample = () => (
  <Disclosure>
    {({ isExpanded }) => (
      <>
        <Button slot="trigger">{isExpanded ? "▾" : "▸"} More</Button>
        <DisclosurePanel>Hidden until opened</DisclosurePanel>
      </>
    )}
  </Disclosure>
);
```

### Disabled

```tsx
const DisabledExample = () => (
  <Disclosure isDisabled>
    {({ isExpanded }) => (
      <>
        <Button slot="trigger">{isExpanded ? "▾" : "▸"} Locked</Button>
        <DisclosurePanel>Not reachable</DisclosurePanel>
      </>
    )}
  </Disclosure>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The key a DisclosureGroup tracks this disclosure by. |
| `isExpanded` | `boolean` |  | Whether it is open (controlled). |
| `defaultExpanded` | `boolean` | `false` | Whether it starts open (uncontrolled). |
| `onExpandedChange` | `(isExpanded: boolean) => void` |  | Called when it opens or closes. |
| `isDisabled` | `boolean` | `false` | The trigger cannot be pressed. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | A Button with slot="trigger" and a DisclosurePanel. |
| `ref` | `Ref<DirectHandle>` |  | The disclosure's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isExpanded` | `boolean` | The panel is open. |
| `isDisabled` | `boolean` | The disclosure is disabled. |
| `state` | `"expanded" \| "collapsed"` | Whether the panel is open. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-expanded` | The panel is open. |
| `data-state` | expanded or collapsed. |
| `data-disabled` | The disclosure is disabled. |

## Keyboard

| Key | Action |
| --- | --- |
| Enter / Space | Opens or closes the panel from the trigger. |

## Accessibility

- Role: button
- Accessible name: The trigger's text
- States: expanded, disabled
- The trigger is a `button` with aria-expanded; the open panel is a `group` named by it.
- A collapsed panel is not mounted.

## Anatomy

- `DisclosureGroup`: A stack of Disclosures where opening one closes the others, or all stay open with allowsMultipleExpanded. Each trigger is its own Tab stop.
- `DisclosurePanel`: The content of a Disclosure. It is mounted while the disclosure is open and named by its trigger.

## DisclosureGroup

A stack of Disclosures where opening one closes the others, or all stay open with allowsMultipleExpanded. Each trigger is its own Tab stop.

### Example

```tsx
const Demo = () => (
  <DisclosureGroup defaultExpandedKeys={["shipping"]}>
    <Disclosure id="shipping">
      {({ isExpanded }) => (
        <>
          <Button slot="trigger">{isExpanded ? "▾" : "▸"} Shipping</Button>
          <DisclosurePanel>Ships in two days</DisclosurePanel>
        </>
      )}
    </Disclosure>
    <Disclosure id="returns">
      {({ isExpanded }) => (
        <>
          <Button slot="trigger">{isExpanded ? "▾" : "▸"} Returns</Button>
          <DisclosurePanel>Free within 30 days</DisclosurePanel>
        </>
      )}
    </Disclosure>
  </DisclosureGroup>
);
```

#### Several open at once, disabled

```tsx
const SeveralOpenAtOnceDisabled = () => (
  <DisclosureGroup allowsMultipleExpanded isDisabled defaultExpandedKeys={["a", "b"]}>
    <Disclosure id="a">
      {({ isExpanded }) => (
        <>
          <Button slot="trigger">{isExpanded ? "▾" : "▸"} First</Button>
          <DisclosurePanel>One</DisclosurePanel>
        </>
      )}
    </Disclosure>
    <Disclosure id="b">
      {({ isExpanded }) => (
        <>
          <Button slot="trigger">{isExpanded ? "▾" : "▸"} Second</Button>
          <DisclosurePanel>Two</DisclosurePanel>
        </>
      )}
    </Disclosure>
  </DisclosureGroup>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `allowsMultipleExpanded` | `boolean` | `false` | Several disclosures can be open at once. |
| `isDisabled` | `boolean` | `false` | Disables every disclosure of the group. |
| `expandedKeys` | `Iterable<Key>` |  | The ids of the open disclosures (controlled). |
| `defaultExpandedKeys` | `Iterable<Key>` |  | The ids of the disclosures open at first (uncontrolled). |
| `onExpandedChange` | `(keys: Set<Key>) => void` |  | Called with the ids of the open disclosures when one opens or closes. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Disclosures, each with an id. |
| `ref` | `Ref<DirectHandle>` |  | The group's host element. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isDisabled` | `boolean` | The group is disabled. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-disabled` | The group is disabled. |

### Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves to the next trigger; there is no arrow navigation. |
| Enter / Space | Opens or closes the disclosure of the focused trigger. |

### Accessibility

- Role: button
- Accessible name: Each trigger's text
- States: expanded, disabled
- The group itself publishes nothing; every disclosure is a `button` and its `group`.

## DisclosurePanel

The content of a Disclosure. It is mounted while the disclosure is open and named by its trigger.

### Example

```tsx
const Demo = () => (
  <Disclosure defaultExpanded>
    <Button slot="trigger">Changelog</Button>
    <DisclosurePanel role="region">Fixed the cursor jump</DisclosurePanel>
  </Disclosure>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `role` | `"group" \| "region"` | `"group"` | The role the panel is published with. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The panel's content. |
| `ref` | `Ref<DirectHandle>` |  | The panel's host element. |

### Accessibility

- Role: group
- Accessible name: The text of the trigger
- Named through aria-labelledby on the trigger; a collapsed panel is not mounted.
