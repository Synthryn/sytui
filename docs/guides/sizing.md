# Size, width and words

Controls are already sized and centred. To change one, give it a **size**, a **width** and its
**words**. Do not give it padding or a height.

```tsx
import { Button, Form, Input, Label, TextField } from "@synthryn/sytui";

export function Invite() {
  return (
    <Form className="flex flex-col gap-4 w-[40ch]" onSubmit={(event) => console.log(event.data)}>
      <TextField name="name">
        <Label>Name</Label>
        <Input />
      </TextField>
      <TextField name="email">
        <Label>Email</Label>
        <Input />
      </TextField>
      <div className="flex flex-row justify-end gap-[1ch]">
        <Button variant="secondary">Cancel</Button>
        <Button type="submit">Send</Button>
      </div>
    </Form>
  );
}
```

## Right and wrong

Right: the buttons say only their words, and line up with the field beside them.

![A field, a Save button and a Cancel button of one height, each label in the middle](../public/media/sizing-right.png)

```tsx
import { Button } from "@synthryn/sytui";

export const right = <Button>Save</Button>;
```

Wrong: padding and heights brought over from a web page. The label leaves the middle, and the
button no longer lines up with anything.

![A very tall Save button with its label at the top, and a Cancel button half as high as the field](../public/media/sizing-wrong.png)

```tsx
import { Button } from "@synthryn/sytui";

export const wrong = <Button className="h-[4rem] px-[6ch] items-start">Save</Button>;
```

## Size

Every control takes the same names and gives them the same height, so a button, a field, a select
and a tab of one size line up.

| `size`      | Kitty graphics | Kitty with `text: "terminal"` | Plain cells |
| ----------- | -------------- | ----------------------------- | ----------- |
| `"small"`   | 1              | 1                             | 1           |
| `"default"` | 2              | 2 (plus 1 row of margin)      | 3           |
| `"large"`   | 3              | 3                             | 3           |
| `"icon"`    | 2              | 2 (plus 1 row of margin)      | 3           |

On plain cells `default` and `large` differ only in the space beside the words.

For content of more than one line, such as a name with its path under it, give a `Button`
`className="h-auto"`. With one line it keeps the height of its size; with more it grows by their
rows and keeps the space above and below even. A `className` function does the same when it keeps
`defaultClassName`.

A `Toolbar` or a `TabList` can give its size to everything inside it; a control's own `size` wins:

```tsx
import { Button, Toolbar } from "@synthryn/sytui";

export const bar = (
  <Toolbar aria-label="File" size="small">
    <Button>Open</Button>
    <Button>Save</Button>
  </Toolbar>
);
```

## Small spacing

Spacing takes whole rows and columns, so a small step such as `gap-1`, `py-1` or `p-1` rounds up to
one row or column. For a denser screen, the `density: "nearest"` option of `run()` rounds to the
nearest cell instead, and those steps add nothing.

## Stacked fields

On cells the focus ring of a three-row field is drawn in the row above and below it as well. Leave two free rows
between stacked tall controls so that their rings do not run into each other.

## Width

A button is as wide as its words. `className="w-full"` makes it fill its parent; `w-[20ch]` makes
it twenty columns. The label stays in the middle.

## Density

A cell is coarse, so padding, margin and gap often come to a part of one. `density` says how such a
length is rounded. Sizes and borders are not affected.

| `density`   | Rounding                                                                         |
| ----------- | -------------------------------------------------------------------------------- |
| `"up"`      | To the nearest cell, and any length above zero keeps at least one (the default). |
| `"nearest"` | To the nearest cell, so less than half a cell is none.                           |
| `"floor"`   | Whole cells only: the most compact.                                              |

Set it for the app with `run(<App />, { density: "floor" })`, or for one part of it with the
`--density` variable of a `ThemeProvider`. `tailwind.theme` can set the variable too, in `:root`
or `@theme`. A value that is none of the three is refused.

```tsx
import { Button, ThemeProvider } from "@synthryn/sytui";

export const compact = (
  <ThemeProvider theme={{ "--density": "floor" }}>
    <Button>Save</Button>
  </ThemeProvider>
);
```

## Classes add

A `className` adds to the component's own styles, and wins only where both set the same thing.
`w-full` keeps the colour, the height and the focus ring. `px-1` changes the side padding and nothing
else.

To throw the default styles away and write your own, pass a function:

```tsx
import { Button } from "@synthryn/sytui";

export const plain = (
  <Button className={() => "flex text-muted-foreground data-[focus-visible]:underline"}>
    Skip
  </Button>
);
```

Nothing of the old look is left, so show keyboard focus yourself, as the underline does here. The
function also receives the state and `defaultClassName`.

## Words

Put the words inside the control, and name a field with a `Label`. A button centres its words. Where
they should start at the left, say `justify-start`.

Text has one body size. With Kitty graphics it is drawn smaller than a web page's 16 px body text
usually looks, because a row is as high as the terminal's font makes it: there is no text size
setting, so change the terminal's font size. `text-lg` and up take two or more rows.
With `text: "terminal"` all text is drawn in the terminal's own font, as large as its cells.
