# SharedElementTransition

<!-- Generated from shared-element-transition.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Layout. To see it live, run `npm run showcase` and open **SharedElementTransition**.

Scopes the SharedElements inside it: one that leaves while a same-named one arrives hands over its place. It renders no element of its own; Tabs, ToggleButtonGroup and RadioGroup use one for their SelectionIndicators.

## Example

```tsx
function Stack(): ReactElement {
  const [low, setLow] = useState(false);
  const dot = <SharedElement name="dot" duration={400} className="w-[16px] h-[16px] bg-primary" />;
  return (
    <SharedElementTransition>
      <div className="flex flex-col">
        <span className="text-muted-foreground">The square glides to the other row.</span>
        <Button onPress={() => setLow(!low)}>Swap</Button>
        <div className="h-[16px]">{low ? null : dot}</div>
        <div className="h-[16px]">{low ? dot : null}</div>
      </div>
    </SharedElementTransition>
  );
}
const Demo = () => <Stack />;
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `children` | `ReactNode` |  | The SharedElements to scope, anywhere below. |

## Accessibility

- Role: none
- Accessible name: None
- Renders nothing itself: it adds no node to the accessibility tree.

## Anatomy

- `SharedElement`: An element that glides from where a same-named one just was, when that one leaves and this one arrives in the same commit. On terminals that draw graphics it moves and scales; on the others it appears in place.

## SharedElement

An element that glides from where a same-named one just was, when that one leaves and this one arrives in the same commit. On terminals that draw graphics it moves and scales; on the others it appears in place.

### Example

```tsx
function Mover(): ReactElement {
  const [right, setRight] = useState(false);
  const box = <SharedElement name="box" className="w-[16px] h-[16px] bg-primary" />;
  return (
    <SharedElementTransition>
      <div className="flex flex-col gap-1">
        <Button onPress={() => setRight(!right)}>Move</Button>
        <div className="flex flex-row">
          <div className="w-[160px]">{right ? null : box}</div>
          <div className="w-[160px]">{right ? box : null}</div>
        </div>
      </div>
    </SharedElementTransition>
  );
}
const Demo = () => <Mover />;
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `name` | `string` |  | Elements with the same name in one SharedElementTransition are one element that moves. |
| `duration` | `number` | `200` | How long the move takes, in milliseconds. |
| `id` | `string` |  | The element id. |
| `className` | `string \| (values) => string` |  | Utilities of the element. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations; the function's defaultStyle carries the move's own. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Content of the element. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isEntering` | `boolean` | The element arrived from another one and has not settled yet. |

### Accessibility

- Role: none
- Accessible name: None
- The element is hidden from assistive technology and ignores the pointer.
- It is committed hidden, then shown at the old place, then released over duration, so it needs a host that reports layout; outside a SharedElementTransition it never moves.
- Under reduced motion it is in place at once.
