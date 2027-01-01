# Coming from Ink

There is no compatibility layer. Keep your state and effects, and change the elements and hooks.

| From Ink                       | In SyTUI                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------- |
| `render(<App />)`              | `run(<App />)`                                                                        |
| `<Box>`                        | `<div className="flex flex-row">`                                                     |
| `<Box flexDirection="column">` | `<div className="flex flex-col">`                                                     |
| `<Text color="green" bold>`    | `<span className="text-success font-bold">`                                           |
| `<Text dimColor>`              | `<span className="text-muted-foreground">`                                            |
| `<Newline>`, `<Spacer>`        | `gap-1` on the parent, `flex-1` on an empty `div`                                     |
| `borderStyle="round"`          | `border border-border rounded-md`, or a `Card`                                        |
| `padding={1}`, `width={20}`    | `p-1`, `w-[20ch]`                                                                     |
| `<Static items>`               | `Scrollback` in a split footer                                                        |
| `useInput`                     | A keymap with `useAction()`, or `onKeyDown` on a focused element                      |
| `useFocus`                     | Nothing: controls take focus by themselves. `tabIndex={0}` for an element of your own |
| `useStdout`                    | `viewport` of `useRenderContext()` for the size                                       |
| `useStdin`, `<Transform>`      | None                                                                                  |
| `measureElement`               | `onLayoutChange`                                                                      |
| `ink-text-input`               | `TextField` with an `Input`                                                           |
| `ink-select-input`             | `ListBox` with `ListBoxItem`, or a `Select`                                           |
| `ink-spinner`                  | `Spinner`                                                                             |
| `ink-testing-library`          | `@synthryn/sytui/testing`                                                             |

`exit` of `useApp()` has the same name and use.

## What behaves differently

- **Ink stays in the shell, SyTUI takes the whole screen.** For a tool that prints results and ends, use a split footer: see "At the bottom of the shell" in the [skill](../SKILL.md).
- **Controls come with keys and mouse.** Drop the arrow-key state of your own lists; `ListBox` has focus, selection, scrolling and type-ahead.
- **Keys go to the focused element.** In Ink every input hook hears every key. Here a command in a keymap is global, and `onKeyDown` belongs to one element. Key events have `key`, `text`, `modifiers` such as `["ctrl"]`, and `ctrlKey`, `shiftKey`, `altKey` and `metaKey`.
- **Spacing counts differently.** An Ink number is a cell. A Tailwind step is half a column or a quarter row, so `w-20` is 10 columns; write `w-[20ch]`.
- **Colours are theme tokens**, so the app fits a light terminal too.
- **`console.log` does not print above the app** on the full screen. It appears after the app ends.

```tsx
import { ListBox, ListBoxItem, run, useApp } from "@synthryn/sytui";

function PickTask() {
  const app = useApp();
  return (
    <div className="flex flex-col gap-1 p-1 bg-background text-foreground">
      <span className="font-bold">Pick a task</span>
      <ListBox aria-label="Tasks" autoFocus onAction={() => app.exit()}>
        <ListBoxItem id="build">Build</ListBoxItem>
        <ListBoxItem id="test">Test</ListBoxItem>
      </ListBox>
    </div>
  );
}

await run(<PickTask />).waitUntilExit();
```
