# Coming from the web

You write React and Tailwind, and there is no DOM, no browser layout and no CSS cascade to lean on.

The same tags with the same Tailwind classes, first in Chrome and then in a terminal that shows
pictures:

| Chrome                                                                                                               | SyTUI                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| ![A sign-in card in Chrome: a title, an email field, a blue button and a link](../public/media/from-web-browser.png) | ![The same card drawn by SyTUI in a terminal, with boxes and text on whole cells](../public/media/from-web-terminal.png) |

Boxes and lines of text stand on whole cells, so gaps and heights round to them. With
[`layout: "pixels"`](api.md#usepixellayout) they keep the browser's pixels. Terminals without pictures show
the same layout in characters.

| On the web                       | In SyTUI                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------ |
| Pixels                           | Cells: a spacing step is half a column, `rem` is 2 columns by 1 row            |
| Padding and height make a button | `Button` comes sized; choose [`size`](sizing.md), do not add padding or height |
| `onChange={(event) => ...}`      | `onChange={(value) => ...}`                                                    |
| Nothing has focus at load        | The first control has focus without a ring; the first Tab shows it             |
| White space collapses            | Kept, except where text shares a line with inline elements                     |
| `<a href>` opens the page        | Without `onClick`, a press opens it, also in others' text; `openLinks: false`  |
| A click hits the topmost box     | The same; a hairline under half a cell yields to what fills the cell           |
| `<input type="checkbox">`        | `Checkbox`                                                                     |
| `<select>`                       | `Select`                                                                       |
| `<dialog>`                       | `Dialog` in `Modal`                                                            |
| `<svg>`, `<canvas>`, `<video>`   | Refused; `Icon`, `Canvas` and `Image`                                          |
| Stylesheet selectors             | Classes on the element; see [the CSS you can write](css.md)                    |
| Font sizes everywhere            | Only with Kitty graphics; cells have one size                                  |
| Blur, blending, transforms       | Partly or not at all: [Limitations](../limitations.md)                         |

```tsx
import { useState } from "react";
import { Button, Input, Label, TextField, run } from "@synthryn/sytui";

function SignIn() {
  const [name, setName] = useState("");
  return (
    <div className="flex flex-col gap-2 p-2 w-[40ch] bg-background text-foreground">
      <TextField value={name} onChange={setName} autoFocus>
        <Label>Name</Label>
        <Input />
      </TextField>
      <Button isDisabled={name === ""}>Sign in</Button>
    </div>
  );
}

await run(<SignIn />).waitUntilExit();
```

A password field is `<TextField type="password">`; `type="password"` on `Input` or a plain `<input>`
does the same. See [Password fields](api.md#password-fields).

Theme colours use shadcn/ui's token names (`background`, `primary`, `muted` and so on), and a
`globals.css` with `:root` and `.dark` tokens can be passed as the theme. See
[Themes](api.md#themes).

To mount a page written for a browser with its HTML tags and classes unchanged, pass the web preset:

```tsx
import { readFileSync } from "node:fs";
import { run } from "@synthryn/sytui";

const Page = () => <main className="p-4">Hello</main>;
const theme = readFileSync("globals.css", "utf8");

await run(<Page />, { tailwind: { preset: "web", theme } }).waitUntilExit();
```

It turns on `preflight` (tags take no default look, borders take the theme's border colour, the
screen takes the page colours) and makes one rewrite: on an HTML tag that holds something, a fixed
height under three rows (`h-9`) with vertical padding or a border is dropped with that padding, so
the box takes its content's height. Each rewrite is logged once as `sytui.preset.rewrite`
(`SYTUI_LOG=info`).
