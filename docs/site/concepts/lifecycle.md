# Lifecycle

One application owns one SyTUI session. The session connects application
state and actions to a native terminal host, then restores every mode it
owned. Keep raw mode, process signals, terminal restoration, and stdin
parsing out of nested components.

## Choose an owner

`runApp({ source, ...options })` creates and runs an app, then resolves with a
run receipt. It installs the default interrupt handling for the run.

`createApp({ source, ...options })` creates an app for a caller-owned
lifecycle. Call `run`, `start`, `step`, and `close` or `dispose` explicitly;
the caller owns interrupt handling, and `createApp` does not install process
signal handlers. The explicit-name aliases `runSytuiApp` and `createSytuiApp`
have the same behavior.

Use `createApp` when an embedding application already owns process signals or
terminal modes. A high-level runner that must leave process signals with its
caller can set `advanced.interrupts: { signalPolicy: "caller" }`. Do not add a
second terminal renderer or lifecycle around an app.

## A run from start to close

```text
create source
    |
start host -> initial snapshot
    |
step / run: state -> scene -> layout -> frame -> route-scoped output
    |             ^                         |
input events ----+-------------------------+
    |
close / dispose -> detach source -> restore owned modes -> receipt
```

The returned app exposes:

- `start()` to initialize the host and return a snapshot;
- `step()` to advance one deterministic host step;
- `run()` to continue until the source or host closes;
- `close()` and `dispose()` as idempotent close operations;
- `invalidate()` to request a repaint after an external change;
- `whenIdle()` to join queued rendering and native input completion, from
  outside the input callback;
- `interaction` for typed keyboard, text, paste, pointer, focus, and resize
  dispatch;
- `styleEnvironment` for resolved terminal style capabilities.

`app.styleEnvironment` is the host-resolved, read-only snapshot used by the
source render context. It exposes the route's observable style decisions,
including `noColor`, `colorDepth`, and `ascii`; it is the right place to report
why a screen is using a plain or monochrome presentation. See [style
environment and no-color negotiation](terminal-model.md#style-environment-and-no-color-negotiation)
for the `NO_COLOR`, `COLORTERM`, `TERM`, and non-TTY rules.

## State and actions

`staticSource(element)` adapts a fixed element or a render function. For a
stateful app, `createAppSource` owns the snapshot and subscription plumbing:

These TSX examples require project-level `jsxImportSource: "sytui"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { createApp, createAppSource } from "sytui";
import { Text } from "sytui/ui";

type State = Readonly<{ status: string }>;

const source = createAppSource<State>({
  initialState: { status: "ready" },
  render: (state) => <Text text={state.status} tone="accent" />,
});

const app = createApp({ source });
source.updateState((state) => ({ status: `${state.status} -> running` }));

try {
  await app.run();
} finally {
  await app.dispose();
}
```

`setState` accepts a replacement state value. `updateState` accepts an updater
function and derives a replacement from the current state. Both operations
notify subscribers synchronously and are ignored after the source has been
disposed. The normal lifecycle disposes the source at most once.

Input callbacks can also update the source with `updateState` or call
`app.invalidate()` to request a repaint. A `null` invalidate result inside a
callback is not a publication acknowledgement. Do not await `app.whenIdle()`
or app cleanup from the callback being processed; the caller can await idle
after it returns, then close the app and restore the terminal modes it owns.

Define semantic commands once in the keymap and use the same command registry
for keyboard dispatch, visible legends, and command-palette rows. A pending
multi-stroke route has a bounded timeout; show its `pendingDisplay` and offer
Escape as the safe cancellation path. Do not parse escape sequences in a
component or maintain a second action route for pointer input.

## Input, output, and cleanup

The native host parses bounded CSI, OSC, DCS, APC, UTF-8, paste, text, mouse,
focus, replies, resize, signals, EOF, and unsupported controls. Unsupported
controls are consumed as controls and never become application text. A route
generation quarantines delayed bytes from a previous terminal owner.

The session commits a frame only when its route, capability epoch, and output
queue are valid. After resize, route change, suspend/resume, or uncertain
output, it requires a complete frame before advancing its recovery baseline.
Close restores owned modes in reverse order and reports cleanup failures
instead of swallowing them.

For an SSH-like route, `@sytui/host-node` accepts a caller-owned duplex stream
through `createSshRemoteSession`. `createSshSessionServer` only admits channels
that the caller has already authenticated. It creates one isolated session per
channel, forwards only the bounded terminal environment allowlist, and never
listens on a socket or ends/destroys the caller-owned channel.
Disconnect callbacks are detached after cleanup, so a rejected or
never-settling callback cannot hold leases or server admission open.

## Errors are part of the lifecycle

Render, input, write, route, capability, and terminal failures use typed errors
or receipts. Host errors expose a stable `code`, `expected`, `received`, and
actionable `remedy`. If cleanup also fails, the primary failure and cleanup
failure remain together as an `AggregateError`.

A run returns an explicit `closed`, `eof`, or `unavailable` outcome. An
unobserved source refresh failure remains available through `lastError`, and
`whenIdle()` waits for queued source renders. Use the error code and remedy in
[troubleshooting](../support/troubleshooting.md) rather than guessing from an
emulator name or runtime brand.
