# Debugging

A SyTUI app owns the terminal, so `console.log` is not where you watch it: on the alternate screen
the app holds what is written to stdout and prints it after it leaves (the last 1 MiB), and a split
footer prints it above itself.

## Run with `sytui dev`

```sh
npx sytui dev src/main.tsx
```

An error thrown while rendering shows on screen instead of ending the app, and a failed build is
printed over the running app with its file and line.

`npx sytui dev src/main.tsx --inspect` starts the Node.js inspector in the app process; attach with
Chrome (`chrome://inspect`) or your editor. `SYTUI_DEVTOOLS=1 npx sytui dev src/main.tsx` connects to
a running React DevTools, with `react-devtools-core` installed.

## The log

```sh
SYTUI_LOG=debug,file=app.jsonl npx sytui dev src/main.tsx
tail -f app.jsonl            # in a second terminal
```

Records are JSON lines and carry metadata, not your text. Useful ones:

| Record                                       | Tells you                                     |
| -------------------------------------------- | --------------------------------------------- |
| `sytui.terminal.route`                       | Whether it draws with Kitty graphics or cells |
| `sytui.commit.failed`                        | A frame was refused, with its error code      |
| `sytui.native.route-rejected`                | A key, click or paste had no target           |
| `SYTUI_STYLE_UNKNOWN_CLASS`, `SYTUI_LIMIT_*` | A class did nothing, and why (`warn`)         |

## Where errors go

- An error while rendering, in an effect or in an element ends the app: the terminal is restored, the
  error is printed, and `waitUntilExit()` rejects. `ErrorBoundary` keeps it to one subtree.
- An error thrown by an event handler is logged and passed to `run`'s `onError`; the app goes on.
  `strictHandlers: true` ends it instead.
- Format a typed error with `formatSytuiError`; codes are listed in
  [error codes](../reference/error-codes.md).

## Slow frames

`SYTUI_PROFILE=1` records each frame and `f12` shows the last one on screen. See
[profiling](product-guide.md#profiling).

## In a test

`view.frame()` is the text on screen, `view.ansi()` and `view.html()` add colours, and
`view.getByRole` shows what a control is called. See [testing in CI](testing-ci.md).
