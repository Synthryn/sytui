# SyTUI showcase

Every [SyTUI](https://synthryn.com/sytui/docs/) component, live in your terminal: try it with the
keyboard or the mouse, switch themes, sizes and states, and read the code behind it. SyTUI is a
terminal UI library for React, styled with Tailwind v4 classes.

```sh
npx @synthryn/sytui-showcase
```

Ctrl+C quits. The first Tab only shows where the focus is; typing a letter on the start page searches
the pages. To keep the command, `npm install --global @synthryn/sytui-showcase`, then run
`sytui-showcase`.

## Options

```text
sytui-showcase [page] [--theme=<id> | --light | --dark] [--cell | --kitty] [--help]
```

- `page`: a component or page to open, such as `button` or `date-picker`.
- `--theme=<id>`: `dark` (the default), `light`, `nord`, `dracula`, `gruvbox`, `solarized-light` or
  `high-contrast`. `--light` and `--dark` are short for the first two.
- `--cell`: draw with text cells. `--kitty`, the default, draws pixels once the terminal proves that
  it takes Kitty graphics.

## What you need

- Node.js 22.22.1+ (22.x), 24.15+ (24.x) or 26. Bun 1.3 or newer also runs it, with
  `bunx --bun @synthryn/sytui-showcase`.
- macOS or Linux with glibc 2.28 or newer (arm64 or x64), Linux with musl such as Alpine (x64), or
  Windows (x64).
- Any terminal. One with Kitty graphics, such as Kitty or Ghostty, draws pixels; the others draw text
  cells in the same layout. Inside tmux it stays on cells unless
  [passthrough is set up](https://synthryn.com/sytui/docs/getting-started#tmux).

[Platforms](https://synthryn.com/sytui/docs/platforms) lists what has been tested.

## The code

The showcase uses only the public `@synthryn/sytui` API. Its source is in
[`showcase/`](https://github.com/Synthryn/sytui/tree/master/showcase).
