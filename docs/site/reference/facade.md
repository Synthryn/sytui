# `sytui` facade

The `sytui` package is the preferred application boundary. Use
`createReactApp({ element })` with React catalogue bindings from `@sytui/react`.
React owns state, components, and effects; the native host owns terminal
rendering and lifecycle details. Source-backed APIs remain for existing
integrations, not as the entry point for new applications.

## Quick scan

| Surface                                                                    | What it covers                                                             | Status                      |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------- | --------------------------- |
| `sytui`                                                                    | `createReactApp`, actions, themes, input, render options, and public types | Supported (incubation)      |
| `@sytui/react`                                                             | React 19 catalogue bindings, hooks, and native-source embedding            | Supported (incubation)      |
| `sytui/ui`                                                                 | Standard component catalogue; see the [catalogue index](ui.md)             | Supported (incubation)      |
| `sytui/starter`                                                            | Deterministic starter generator for a new empty directory                  | Private incubation aid      |
| `sytui/jsx-runtime` and `sytui/jsx-dev-runtime`                            | JSX compiler targets selected by TypeScript                                | Public compiler entries     |
| `@sytui/host-node`, `@sytui/jsx`, `@sytui/ui`, and implementation subpaths | Lower-level host or implementation packages                                | Not an application contract |

## Lifecycle choice

| Choose                                    | Ownership                                                                                | Typical use                       |
| ----------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------- |
| `createReactApp({ element, ...options })` | The app owns one React root; the caller runs and closes the app and owns process signals | Applications that own the process |
| `runReactApp({ element, ...options })`    | Runs the app to exit with the default interrupt policy, signals and failure cleanup      | Applications SyTUI should run     |

`createReactApp` accepts theme, keymap, actions, interaction, `onCommitted` (see
[Observing committed frames](../concepts/index.md#observing-committed-frames))
and advanced host options without manual root/source/action-registry wiring. Its returned app
supports `start`, `step`, `run`, `invalidate`, `whenIdle`, `close`, and `dispose`.
Closing unmounts React and releases effects, subscriptions, and owned action
registrations. `close()` and `dispose()` are idempotent; use one terminal
lifecycle owner and close it in `finally`. An external source embedded through
`NativeSource` remains caller-owned and must be disposed separately.

## Public groups

| Group                       | Start with                                                       | Canonical detail                                                                                                  |
| --------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| App lifecycle and sources   | `createReactApp`, `runReactApp`, `NativeSource` (`@sytui/react`) | [Lifecycle and ownership](../concepts/lifecycle.md) and [getting started](../getting-started/index.md)            |
| Keymaps and interaction     | `compileKeymap`, `defineKeymap`, `app.interaction`               | [Common workflows](../guides/common-workflows.md) and [navigation and overlays](../guides/navigation-overlays.md) |
| Themes and terminal styling | `defineTheme`, `createThemeProvider`, `cx`                       | [Themes and utilities](../guides/themes-utilities.md) and [terminal model](../concepts/terminal-model.md)         |
| Caller-owned integrations   | Auth, settings, extension, editor, and transaction adapters      | [Adapter contracts](adapters.md)                                                                                  |
| Terminal clipboard          | `app.clipboard.write`                                            | [Clipboard writes](#clipboard-writes)                                                                             |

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
commits forever. Pass `onRenderFeedbackLoop` to `createReactApp` or `runReactApp`
in development to find the cause; it is called once per streak with
`{ consecutiveFrames }` after 64 consecutive self-requested frames, and never in
production unless you pass it. Source changes that arrive between renders
(timers, streams, input) end the streak and are never reported.

```ts
import type { ReactNode } from "react";
import { createReactApp } from "sytui";

declare const element: ReactNode;

const app = createReactApp({
  element,
  ...(process.env.NODE_ENV !== "production" && {
    onRenderFeedbackLoop: ({ consecutiveFrames }) =>
      console.error(`render feedback loop: ${consecutiveFrames} frames`),
  }),
});
```

## Clipboard writes

`await app.clipboard.write(text)` sends OSC 52 through the native terminal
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
