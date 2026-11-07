# `sytui` facade

The `sytui` package is the preferred application boundary. Use
`run(<App />)` with React catalogue bindings from `@sytui/react`.
React owns state, components, and effects; the native host owns terminal
rendering and lifecycle details. Source-backed APIs remain for existing
integrations, not as the entry point for new applications.

## Quick scan

| Surface                                                                    | What it covers                                                  | Status                      |
| -------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------- |
| `sytui`                                                                    | `run`, actions, themes, input, render options, and public types | Supported (incubation)      |
| `@sytui/react`                                                             | React 19 catalogue bindings, kit components and hooks           | Supported (incubation)      |
| `sytui/ui`                                                                 | Standard component catalogue; see the [catalogue index](ui.md)  | Supported (incubation)      |
| `sytui/starter`                                                            | Deterministic starter generator for a new empty directory       | Private incubation aid      |
| `@sytui/host-node`, `@sytui/jsx`, `@sytui/ui`, and implementation subpaths | Lower-level host or implementation packages                     | Not an application contract |

## Starting an app

| Call                                    | Ownership                                                                                |
| --------------------------------------- | ---------------------------------------------------------------------------------------- |
| `run(element, options)`                 | Owns one React root and the process boundary: default interrupt policy, signals, cleanup |
| `useApp().exit()` (from `@sytui/react`) | The only in-app exit; `handle.exit()` does the same from outside the tree                |

`run` accepts theme, keymap, actions, interaction, `onCommitted` (see
[Observing committed frames](../concepts/index.md#observing-committed-frames))
and advanced host options without manual root/source/action-registry wiring. It
returns `{ exit(), waitUntilExit(), rerender(element) }`. Exiting unmounts React
and releases effects, subscriptions, and owned action registrations; `exit()` is
idempotent. An embedding that keeps process signals sets
`advanced.interrupts.signalPolicy: "caller"`. An external store or controller
read with `useSyncExternalStore` remains caller-owned and must be disposed
separately once `waitUntilExit()` settles.

Components reach the terminal through hooks from `@sytui/react`:
`useClipboard()` and `useCapabilities()` (below). The `app.interaction` and
`app.invalidate()` surfaces named below belong to the hosted `SytuiApp` of the
in-repo harness (`sytui/_internal/host`); the `run` handle does not expose them.

## Public groups

| Group                       | Start with                                                  | Canonical detail                                                                                                  |
| --------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Application chrome          | Kit: `NavList`, `SearchField`, `ActionBar`, `StatusLine`    | [Kit components](kit.md)                                                                                          |
| App lifecycle               | `run`, `useApp`                                             | [Lifecycle and ownership](../concepts/lifecycle.md) and [getting started](../getting-started/index.md)            |
| Keymaps and interaction     | `compileKeymap`, `defineKeymap`, `app.interaction`          | [Common workflows](../guides/common-workflows.md) and [navigation and overlays](../guides/navigation-overlays.md) |
| Themes and terminal styling | `defineTheme`, `createThemeProvider`, `cx`                  | [Themes and utilities](../guides/themes-utilities.md) and [terminal model](../concepts/terminal-model.md)         |
| Caller-owned integrations   | Auth, settings, extension, editor, and transaction adapters | [Adapter contracts](adapters.md)                                                                                  |
| Terminal clipboard          | `useClipboard`, `useCapabilities`                           | [Clipboard writes](#clipboard-writes)                                                                             |

## Application focus

`interactionOptions.defaultFocusTarget` names the target the app prefers, read at
every publication. It is focused at startup and whenever focus must move because
its target left; if the default is not rendered yet, the first eligible target
holds focus until it appears, unless focus moves first. Focus that is still
valid, modal invoker restoration, pointer presses and roving replacement keep
precedence. The first frame is painted with
the predicted focus. `app.interaction.focus(nodeId)` moves focus immediately and
is refused while a dispatch or render owns input; `app.interaction.focusOnPublish(nodeId)`
is safe there and focuses the target when the next publication commits, if it is
eligible in that publication (an open modal excludes targets outside it) and
focus has not moved since the call, so a late request never overrides the user.
Call `app.invalidate()` when nothing else renders. React components call
`useFocusRequest()` from `@sytui/react`, which also renders the frame that
applies the request. A request that focuses a node inside a scroll area also
scrolls every scroll owner of that node just far enough to reveal it, in the
frame that applies the request; keyboard and pointer focus changes do not scroll.

## Render feedback loop diagnostic

A render that invalidates its own source (a subscriber notified while the frame
renders) schedules the next frame from inside the previous one, so an idle app
commits forever. Pass `onRenderFeedbackLoop` to `run`
in development to find the cause; it is called once per streak with
`{ consecutiveFrames }` after 64 consecutive self-requested frames, and never in
production unless you pass it. Source changes that arrive between renders
(timers, streams, input) end the streak and are never reported.

```ts
import type { ReactNode } from "react";
import { run } from "sytui";

declare const element: ReactNode;

await run(element, {
  ...(process.env.NODE_ENV !== "production" && {
    onRenderFeedbackLoop: ({ consecutiveFrames }) =>
      console.error(`render feedback loop: ${consecutiveFrames} frames`),
  }),
}).waitUntilExit();
```

## Clipboard writes

`await useClipboard().write(text)` (from `@sytui/react`, inside a component of a `run` app) sends OSC 52 through the native terminal
worker, after the frames queued before it and never inside one, and fenced to
the terminal route it was issued on. It resolves to
`{ ok: true, transport: "osc52", acceptance: "unconfirmed" }`: terminals do not
reply to OSC 52, so whether the terminal accepted the text stays unknown. On a
tmux route the sequence is wrapped in a DCS passthrough and the receipt says
`transport: "osc52-tmux"`; tmux forwards it only with `allow-passthrough` on. Without
a physical native terminal it resolves to
`{ ok: false, code: "SYTUI_CLIPBOARD_UNAVAILABLE" }`; a failed write resolves to
`SYTUI_CLIPBOARD_WRITE_FAILED`. Do not write OSC 52 to `process.stdout` yourself;
it can interleave with a frame.

`useCapabilities()` returns the live, route-scoped capability evidence of the
running application: `supports(feature)`, `get(feature)`, `snapshot` and
`pointer`. Unknown never implies support.

## Canonical documents

- [Getting started](../getting-started/index.md) is the offline packed-consumer
  runbook.
- [`sytui/ui` catalogue](ui.md) contains the complete component inventory,
  versioned manifest, and headless contracts.
- [Common workflows](../guides/common-workflows.md) contains task-oriented
  lifecycle, action, and state recipes.
- [Tailwind and CSS migration](../guides/tailwind-css-migration.md) maps an
  existing terminal application to the public boundary.
- [Stability and release terminology](stability.md) defines the current
  support and package status.
