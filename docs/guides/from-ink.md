# Coming from Ink

Both put React in a terminal. SyTUI has no Ink compatibility layer, so you change the elements and
hooks.

| Ink                            | SyTUI                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------- |
| `render(<App />)`              | `run(<App />)`                                                                  |
| `<Box flexDirection="row">`    | `<div className="flex flex-row">`; a `div` stacks its children by default       |
| `<Box flexDirection="column">` | `<div className="flex flex-col">`                                               |
| `<Text color="green" bold>`    | `<span className="text-success font-bold">`                                     |
| `borderStyle="round"`          | `className="border rounded-md"`                                                 |
| `padding={1}`, `width={20}`    | `className="p-2 w-40"` (a spacing step is half a column)                        |
| `useInput`                     | `onKeyDown` on a focused element, or `useAction` with a `keymap`                |
| `useFocus`, `useFocusManager`  | Controls take focus by themselves; `autoFocus`, `FocusScope`, `useFocusManager` |
| `useApp().exit()`              | `useApp().exit()`                                                               |
| `<Static items>`               | `<Scrollback items>` with `advanced.screenMode: "split-footer"`                 |
| `ink-text-input`               | `TextField` with `Input`                                                        |
| `ink-select-input`             | `ListBox` with `ListBoxItem`                                                    |
| `ink-spinner`                  | `Spinner`                                                                       |
| `measureElement`               | `onLayoutChange`                                                                |
| `useStdin`, `<Transform>`      | No counterpart                                                                  |
| `ink-testing-library`          | `@synthryn/sytui/testing`                                                       |

```tsx
import { ListBox, ListBoxItem, run } from "@synthryn/sytui";

await run(
  <div className="flex flex-col gap-1 p-2 border rounded-md">
    <span className="font-bold">Pick a task</span>
    <ListBox aria-label="tasks" autoFocus onAction={(key) => console.log(key)}>
      <ListBoxItem id="build">Build</ListBoxItem>
      <ListBoxItem id="test">Test</ListBoxItem>
    </ListBox>
  </div>,
).waitUntilExit();
```

Differences you will meet:

- The mouse works: hover, click, wheel and selection.
- `Input` reports `onChange` with the text, and key events have `modifiers` (`["ctrl"]`), not
  `ctrlKey`.
- The first focusable element has focus at start without showing it: the first Tab shows it. A page
  scrolls to it, except in a container mounted with `offsetRow` or `offsetColumn`, which the first
  Tab scrolls.
- The app takes the alternate screen. For output that stays in the shell, use inline mode
  (`advanced.screenMode: "split-footer"`, see [the API guide](api.md#inline-mode)).
