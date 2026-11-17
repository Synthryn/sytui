# SelectionIndicator

<!-- Generated from selection-indicator.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Selection. To see it live, run `npm run showcase` and open **SelectionIndicator**.

A mark inside a Tab, ToggleButton or Radio that shows only while that item is selected and glides to the next one when the selection moves. It animates on terminals that draw graphics and appears in place on the others.

## Example

```tsx
const Demo = () => (
  <Tabs>
    <TabList aria-label="Mode">
      <Tab
        id="edit"
        textValue="Edit"
        className="relative flex px-2 data-[selected]:text-primary-foreground"
      >
        <SelectionIndicator />
        Edit
      </Tab>
      <Tab
        id="preview"
        textValue="Preview"
        className="relative flex px-2 data-[selected]:text-primary-foreground"
      >
        <SelectionIndicator />
        Preview
      </Tab>
    </TabList>
    <TabPanel id="edit">Compose text</TabPanel>
    <TabPanel id="preview">Rendered text</TabPanel>
  </Tabs>
);
```

### In a ToggleButtonGroup

```tsx
const InAToggleButtonGroup = () => (
  <ToggleButtonGroup aria-label="Align" defaultSelectedKeys={["left"]} disallowEmptySelection>
    <ToggleButton
      id="left"
      className="relative flex px-2 bg-muted data-[selected]:text-primary-foreground"
    >
      <SelectionIndicator />
      Left
    </ToggleButton>
    <ToggleButton
      id="right"
      className="relative flex px-2 bg-muted data-[selected]:text-primary-foreground"
    >
      <SelectionIndicator />
      Right
    </ToggleButton>
  </ToggleButtonGroup>
);
```

### In a RadioGroup, 400 ms

```tsx
const InARadioGroup400Ms = () => (
  <RadioGroup aria-label="Size" defaultValue="small">
    <Radio
      value="small"
      className="relative flex flex-row gap-1 data-[selected]:text-primary-foreground"
    >
      <SelectionIndicator duration={400} />
      Small
    </Radio>
    <Radio
      value="large"
      className="relative flex flex-row gap-1 data-[selected]:text-primary-foreground"
    >
      <SelectionIndicator duration={400} />
      Large
    </Radio>
  </RadioGroup>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `isSelected` | `boolean` |  | Shows the indicator whatever the item it sits in; by default it follows that item. |
| `duration` | `number` | `200` | How long the move to the next item takes, in milliseconds. |
| `id` | `string` |  | The element id. |
| `className` | `string \| (values) => string` | `absolute inset-0 bg-primary` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations; the function's defaultStyle carries the move's own. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Content of the indicator. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isEntering` | `boolean` | The indicator arrived from another item and has not settled yet. |

## Accessibility

- Role: none
- Accessible name: None
- The indicator is hidden from assistive technology and ignores the pointer; the item's own selected state carries the meaning.
- The item must be relative (Tab, ToggleButton and Radio are by default) for the indicator to fill it. Put the indicator first in the item: content after it paints over it.
- Tabs, ToggleButtonGroup and RadioGroup scope a SharedElementTransition, so no wiring is needed; outside one the indicator appears without moving.
- Under reduced motion the indicator is in place at once.
