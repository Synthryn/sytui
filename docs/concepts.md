# How SyTUI works

A SyTUI app is one React tree that runs in Node (or Bun) and is drawn by a Rust engine.

## Components in TypeScript, rendering in Rust

React owns components and state. The reconciler turns each commit into a batch of mutations for
the engine, which keeps its own tree and does style, layout, input, focus, scrolling, motion and
output. Input comes back as semantic events, which reach your handlers as `onPress`, `onChange`,
`onKeyDown` and the like. There is no DOM, and no JavaScript renderer behind the engine.
[Architecture](architecture.md) has the layer by layer picture.

## Elements and components

HTML tags such as `div`, `span`, `button` and `input` are the primitives, and `className`
utilities decide the rest. Behaviour (menus, dialogs, tables, pickers) comes from the
[components](https://synthryn.com/sytui/docs/components/), which expose their state as `data-*` attributes and render
props. The [API guide](guides/api.md#html-elements) lists what each tag does.

## Styling is Tailwind

The official Tailwind v4 compiler turns class names into small style programs that the engine
evaluates, so `hover:`, `focus-visible:`, `data-*:`, `dark:` and breakpoints need no JavaScript.

## Two routes, one layout

- **Kitty route:** pixels through the Kitty graphics protocol: radii, gradients, shadows,
  opacity, images and proportional text.
- **Cell route:** the same layout degraded to text cells and SGR colour.

The route is chosen from what the terminal answers, never from its name. See
[Platforms](platforms.md) and [Limitations](limitations.md).

## Units are cells

Lengths snap to whole terminal cells: one line is one row and `1ch` is one column. Breakpoints
and container queries measure cells, so an app stays usable at 20 columns when its styles do.

## Testing without a terminal

`@synthryn/sytui/testing` mounts your tree on a real native session behind scripted terminal
streams, with a manual clock. See [Test your app](getting-started.md#test-your-app).
