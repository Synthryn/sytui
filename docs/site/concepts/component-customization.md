# Component customization

First-party components ship an optional, coherent default appearance. Every
part of it is replaceable, and the component keeps its behavior either way:
roles, focus eligibility, commands, bindings and lifecycle do not depend on
which presentation is chosen.

The contract below is verified from the native cell frame for `Button`,
`Input`, `Checkbox`, `List`, `Dialog` and `Tabs` (see
`packages/sytui-ui/test/component-override-pilot.test.ts`), and listed per
component in the [catalogue reference](../reference/ui.md).

## Override layers

For one surface the layers apply from the weakest to the strongest:

| Layer               | Source                                      | Wins over                     |
| ------------------- | ------------------------------------------- | ----------------------------- |
| First-party default | the component's default utilities or recipe | nothing                       |
| Caller utilities    | `className`                                 | the default                   |
| Caller typed style  | `style` (`paint`, `layout`, ...)            | utilities, including a part's |
| Part typed style    | `partStyles.<part>.style`                   | the root `style`              |
| Part utilities      | `partStyles.<part>.className`               | the default and `className`   |

Typed style outranks every utility source: a `partStyles.root.className` of
`bg-accent` loses to a root `style.paint.background`, exactly as `className`
does. Use `partStyles.root.style` when a part must beat the root `style`.
State variants keep their usual specificity, so a caller's base utility such as
`bg-danger` does not replace a default `focus:` variant; write `focus:bg-danger`
to change the focused paint.

A part override reaches only its own surface. Styling `content`, `input`,
`item`, `title` or `tabpanel` does not repaint the root, and styling the root
does not repaint the child parts.

## Kit components

The [kit components](../reference/kit.md) in `@sytui/react` (`GlyphIcon`, `Chip`,
`NavItem`/`NavList`, `SearchField`, `ActionBar`, `Steps`, `StatusLine`, `Kbd`,
`Stepper`, `SwatchGroup`, `RadioCard`, `Toggle`) follow the same layers through
`className`, `style` and a typed `partStyles` whose keys are that component's part
names. Each also exports a `…Variants` function returning the default utilities
per part, so a replacement built from primitives starts from the same defaults.
Behavior (commands, roles, selected state) does not depend on the presentation.

## Replacing a recipe

- **Per instance.** `style: { recipe: "name" }` on the root, or
  `partStyles.<part>.style.recipe`, drops that surface's first-party default
  utilities. The theme recipe `name` resolves instead and `className`, `style`
  and part overrides still layer over it.
- **Globally.** A theme replaces a first-party recipe by defining a recipe of
  the same name (for example `ui-button`, `ui-input`, `ui-checkbox`, `ui-menu`,
  `ui-dialog`, `ui-surface`) in `theme.recipes`. Every instance that selects it
  with `style: { recipe: "ui-button" }` then uses the replacement. First-party
  defaults are applied as utilities, not looked up in `theme.recipes`, so an
  instance that does not name a recipe keeps the default appearance; wrap the
  component once in your own helper to make the replacement the app-wide default.
  Tokens and `utilityAliases` in the theme restyle the defaults themselves.
- **Unstyled.** There is no universal unstyled switch. Replace the recipe of the
  root and of every part with an empty recipe (`{ base: {} }`); the result paints
  nothing. `paint: false` is not an unstyled switch.

What a replaced presentation keeps:

- **Structure and behavior.** Text, roles, bindings, focus eligibility and
  commands are unchanged. Replacing the recipe of a `Dialog` `close` part is
  separate from showing it: giving `partStyles.close` is what makes a dialog show
  its close action.
- **Geometry that is not part of the recipe.** Default widths such as the
  `Button` fill share, and layout the component computes (tab widths, list
  windows), stay. Change them with `className` or `style.layout`.
- **The disabled cue** is owned by the replacement recipe through its `disabled`
  variant; the first-party dim is not added to a replaced recipe.
- **The invalid cue** on `Input` (danger foreground and border) stays, because a
  recipe has no `invalid` predicate. Override it with `className` or `style`.

## Focus cues

Every default surface marks focus with something that does not depend on colour:
`inverse` for `Button`, `Input`, `Checkbox` and `List` items, and `inverse` plus
`underline` for `Tabs`, where the selected tab already paints `inverse`.
A custom theme may choose any colours.

## Width behavior of the first-party recipes

| Component  | Default width                                                       |
| ---------- | ------------------------------------------------------------------- |
| `Button`   | takes a fill share of its row; `className="w-auto"` hugs the label  |
| `Input`    | fills its parent                                                    |
| `Checkbox` | fills its parent                                                    |
| `List`     | fills its parent; height follows its items                          |
| `Tabs`     | each tab fills its share; below 40 columns tabs fit their labels    |
| `Dialog`   | sized by `columns` and placed by `placementColumn` / `placementRow` |
