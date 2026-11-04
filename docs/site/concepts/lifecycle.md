# Lifecycle

One application owns one persistent React root and one SyTUI session. React
owns state, effects and component evaluation; the native host owns layout,
input routing and terminal output. Keep raw mode, process signals, terminal
restoration and stdin parsing out of nested components.

## Choose an owner

Use `createReactApp({ element, ...options })` from `sytui`. Call `run`, `start`,
`step` and `close` or `dispose` on the returned app. The caller owns process
signals; this entrypoint installs no signal handlers. Use
`runReactApp({ element, ...options })` when SyTUI should own the process
boundary: it installs the default `SIGINT`/`SIGTERM` handlers, restores the
terminal and releases Kitty images on a signal or fatal failure, re-raises a
terminating signal after cleanup, and resolves with the run receipt.

```tsx
import { createReactApp } from "sytui";
import { Text } from "@sytui/react";

const app = createReactApp({ element: <Text text="ready" /> });
try {
  await app.run();
} finally {
  await app.close();
}
```

Configure `jsxImportSource: "@sytui/react"`; see
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).
Do not create a second root or terminal renderer around this app.

## A run from start to close

```text
createReactApp -> mount React tree
    |
start host -> initial frame
    |
step / run: React state -> scene -> layout -> frame -> route-scoped output
    |                        ^                      |
input events ----------------+----------------------+
    |
close / dispose -> unmount React -> restore owned modes -> receipt
```

The returned app exposes:

- `start()` to initialize the host and return a snapshot;
- `step()` to advance one deterministic host step;
- `run()` to continue until the host closes;
- `close()` and `dispose()` as idempotent close operations;
- `invalidate()` to request a repaint after an external change;
- `whenIdle()` to join queued rendering and native input completion, from
  outside the input callback;
- `interaction` for typed keyboard, text, paste, pointer, focus and resize;
- `styleEnvironment` for resolved terminal style capabilities.

Closing releases React effects, subscriptions and root-owned action leases.
Construction failure also unmounts the React tree. A caller-supplied action
registry remains caller-owned; the root releases only its own registrations.

`app.styleEnvironment` is the host-resolved read-only style snapshot, including
`noColor`, `colorDepth` and `ascii`. See
[style environment and no-color negotiation](terminal-model.md#style-environment-and-no-color-negotiation).

## State and actions

Use React state/hooks and catalogue `onAction` callbacks, or pass stable
semantic command handlers in `actions`. `useRenderContext()` from
`@sytui/react` supplies the live viewport. React subscriptions re-render the
same root; application code does not implement a source or copy its registry.
Non-action state changes render in the next host frame, so a component that
reads host fields such as `measuredScrollFor` sees the current frame's context
([details](index.md#frame-consistent-host-context)).

Input callbacks may update state or call `app.invalidate()`. A `null`
invalidate result inside a callback is not a publication acknowledgement. Do
not await `app.whenIdle()` or cleanup from the callback being processed; await
idle after it returns, then close the app.

Define semantic commands once in the keymap and use the same registry for
keyboard, visible legends and command-palette rows. A pending multi-stroke
route has a bounded timeout; show its `pendingDisplay` and offer Escape as the
safe cancellation path. Do not parse escape sequences in a component.

## Existing native sources

`createReactApp` and `runReactApp` are the only application entry points. An
`NativeSource` embeds an existing native screen (a `NativeScreenSource`) in the
owned React tree. It subscribes while mounted but never disposes its source;
the embedding owner must do so separately.

## Input, output, and cleanup

The native host parses bounded CSI, OSC, DCS, APC, UTF-8, paste, text, mouse,
focus, replies, resize, signals, EOF and unsupported controls. Unsupported
controls never become application text. A route generation quarantines delayed
bytes from a previous terminal owner.

The session commits a frame only when its route, capability epoch and output
queue are valid. After resize, route change, suspend/resume or uncertain output,
it requires a complete frame before advancing its recovery baseline. Close
restores owned modes in reverse order and reports cleanup failures.

For SSH-like routes, `@sytui/host-node` accepts a caller-owned duplex stream
through `createSshRemoteSession`. `createSshSessionServer` admits only channels
that the caller has already authenticated. It creates one isolated session per
channel, forwards only the bounded terminal environment allowlist and never
listens on a socket or ends the caller-owned channel. Disconnect callbacks are
detached after cleanup, so rejected or pending callbacks cannot hold leases or
server admission open.

## Errors are part of the lifecycle

Render, input, write, route, capability and terminal failures use typed errors
or receipts. Host errors expose stable `code`, `expected`, `received` and
`remedy` fields. If cleanup also fails, the primary and cleanup failures remain
together as an `AggregateError`.

A run returns an explicit `closed`, `eof` or `unavailable` outcome. An unobserved
refresh failure remains available through `lastError`; `whenIdle()` waits for
queued rendering. Use the error code and remedy in
[troubleshooting](../support/troubleshooting.md) rather than guessing from an
emulator or runtime name.
