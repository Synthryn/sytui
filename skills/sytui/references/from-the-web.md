# Coming from the web

What changes when you know React, Tailwind, shadcn/ui and React Aria. State, effects, refs and context work as in React.

## Names

The left column does not exist in SyTUI or does nothing there.

| From the web                                             | In SyTUI                                                                           |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `onClick` on a component                                 | `onPress`                                                                          |
| `onChange={(event) => event.target.value}`               | `onChange={(value) => ...}`, also on `<input>`                                     |
| `onSubmit` with `preventDefault`                         | `onSubmit={({ data }) => ...}` on `Form`; `data` holds the named fields            |
| `disabled`, `checked`, `open`, `required` on a component | `isDisabled`, `isSelected`, `isOpen`, `isRequired`                                 |
| `onCheckedChange`, `onValueChange`                       | `onChange` on a checkbox, switch or field, `onSelectionChange` on a select or tabs |
| `value` of a tab, an option or a menu item               | `id`; the parent takes `selectedKey` or `selectedKeys`                             |
| `variant="outline"` or `"ghost"` on a button             | `variant="secondary"` or `"quiet"`                                                 |
| `size="sm"`, `size="lg"`                                 | `size="small"`, `size="large"`                                                     |
| `loading` on a button                                    | `isPending`                                                                        |
| `asChild`                                                | Nest the parts: a trigger component holds a `Button` and the overlay               |
| `htmlFor`                                                | Put the `Label` inside the field                                                   |
| `Accordion`, `Collapsible`                               | `DisclosureGroup`, `Disclosure`                                                    |
| `Alert`                                                  | `Notice`                                                                           |
| `AlertDialog`                                            | `Dialog` in a `Modal`                                                              |
| `Command`                                                | `CommandPalette`                                                                   |
| `DropdownMenu`                                           | `MenuTrigger` with a `Popover` and a `Menu`                                        |
| `ContextMenu`                                            | `ContextMenuTrigger` with a `Menu`                                                 |
| `Progress`                                               | `ProgressBar`, or `Meter` for a level                                              |
| `ScrollArea`                                             | `ScrollPanel`, or `overflow-y-auto`                                                |
| `Textarea`                                               | `TextArea` in a `TextField`                                                        |
| `Avatar`, `Carousel`                                     | None                                                                               |
| `<select>`, `<details>`                                  | `Select`, `Disclosure`; the tags do not open or close                              |
| `<dialog>`                                               | `Dialog` in a `Modal`                                                              |
| `<input type="checkbox">`                                | `Checkbox` or `Switch`                                                             |
| `<svg>`, `<canvas>`, `<video>`                           | `Icon`, `Canvas`, `Image`; the tags throw                                          |
| `window`, `document`, `requestAnimationFrame`            | None. The size in cells is `viewport` of `useRenderContext()`                      |

`Card`, `Badge`, `Skeleton`, `Sidebar` and `Sheet` have the names you know, and so has `cn()`. Component sizes and variants are in [Components](components.md).

## What is like the web

- Flex, grid, absolute and sticky positions, overflow, container queries and `truncate`.
- Text and inline tags in a plain `div` share its lines. `flex-col` and `gap-*` need `flex` or `grid`.
- `hover:`, `focus-visible:`, `group-hover:`, `has-[...]:`, `dark:` and `motion-reduce:`. Components show their state as `data-[selected]:`, `data-[hovered]:` and the like.
- `font-bold`, `italic`, `underline`, and the palette of shadcn/ui as token names. A `globals.css` can be passed as `tailwind.theme`.

## What is not

- Lengths round to whole cells, unless the app runs with `layout: "pixels"`. A cell is about twice as high as it is wide.
- `border` costs a row at the top and one at the bottom, and a column at each side. Prefer a fill or space.
- `text-sm` to `text-9xl` and font families show only with Kitty graphics.
- `rotate-*`, `skew-*`, `blur-*`, `float-*`, `columns-*`, `list-disc` and `sr-only` are refused. Write a bullet as text.
- Only colours, opacity, `translate` and `scale` have transitions, and only `animate-spin`, `-ping`, `-pulse` and `-bounce` play.
- A selector of your own works for one class with states. Descendants, tags and ids do not match.
- A `defaultValue` on an `Input` inside a field is ignored. Put it on the field.
- A long list in `overflow-y-auto` opens at its first row and mounts every row. A chat or a log is a `VirtualFeed`.
- In a flex row an item keeps the width of its longest word. Add `min-w-0` to let it shrink and `shrink-0` to keep a fixed width.
- There is no page to scroll. Give the root `h-full`, and one child `flex-1 min-h-0 overflow-y-auto`.

A class that cannot work is logged with its reason (`SYTUI_LOG=warn`); `strictUtilities: true` in `run()` or `render()` makes it an error. `docs/tailwind-support.md` lists each class for both ways of drawing, and `docs/guides/css.md` the selectors.
