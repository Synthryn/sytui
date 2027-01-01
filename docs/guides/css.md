# CSS you can write

Style with Tailwind classes on the element (see [Styling](api.md#styling-with-tailwind-classes) and
[Tailwind support](../tailwind-support.md)). Rules of your own go in `tailwind.theme`, the option of
`run` and `render`, beside your `@theme` tokens. A rule styles an element through a class name.

```tsx
import { run } from "@synthryn/sytui";

const theme = `
@layer components {
  .badge { color: var(--color-primary-foreground); background: var(--color-primary); }
}
.badge[data-urgent] { font-weight: bold; }
`;

await run(
  <span className="badge" data-urgent="">
    3 failed
  </span>,
  { tailwind: { theme } },
).waitUntilExit();
```

## The terminal's own colours

`ansi16-red` (with `ansi16-bright-red` and the other names) and `ansi256-208` are colour values
that send the terminal's own palette entry, so its colour scheme decides what shows:
`text-[ansi16-red]`, `style={{ backgroundColor: "ansi256-21" }}` or a theme colour. They have no
channels of their own, so an opacity modifier and `color-mix()` refuse them.

## Which rules apply

Measured on the cell route with the testing API, on macOS, 2026-12-29: one element, one rule each,
reading the colour of its cell. Kitty graphics and other selectors were not tested.

| Written                                       | Applies |
| --------------------------------------------- | ------- |
| `.badge { }`                                  | yes     |
| `.other, .badge { }` (a list)                 | yes     |
| `.badge[data-on] { }`                         | yes     |
| `.badge { &[data-on] { } }` (nesting)         | yes     |
| `.badge, .tag { &[data-on] { } }` (on a list) | yes     |
| `.badge { @apply font-bold; }`                | yes     |
| `@utility name { }`                           | yes     |
| `@layer components { .badge { } }`            | yes     |
| `@media (prefers-color-scheme: dark) { }`     | yes     |
| `@supports (display: grid) { }`               | yes     |
| `var()` and `calc()` in a value, `!important` | yes     |
| `.a.b { }` (two classes)                      | no      |
| `.parent .badge { }`, `.parent > .badge { }`  | no      |
| `span { }`, `#name { }`                       | no      |
| `.badge:not(.other) { }`                      | no      |

A rule outside a layer wins over a utility class on the same element. A rule in `@layer components`
loses to it, which is usually what you want. For a state or a parent's state use the variants on the
element (`hover:`, `group-hover:`, `data-[selected]:`, `has-[...]:`) instead of a selector.

A class whose rule is a `no` above is reported as `SYTUI_STYLE_UNSUPPORTED_CLASS`, with the reason
(for example `class .parent` or `candidate is not the selector subject`) and the advice to use an
equivalent utility. With `strictUtilities` it is an error.

## What is refused or skipped

- A rule whose selector has no class is logged at start as `sytui.tailwind.rule-never-applies`.
- `@plugin` and `@config` are refused. An `@import` of anything but `tailwindcss` is skipped and
  logged as `sytui.theme.skipped`.
- `prefix(...)` and resets such as `--*: initial` leave the built-in components as they are: see
  [Themes](api.md#themes).
- A `ThemeProvider` theme carries tokens: see [Themes](api.md#themes).
- Your own `@keyframes` are not played; `animate-spin`, `-ping`, `-pulse` and `-bounce` are.
- A declaration the engine cannot draw is dropped with a warning: see [Limitations](../limitations.md).
