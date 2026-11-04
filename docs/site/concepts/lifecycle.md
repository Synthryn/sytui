# Lifecycle

One application owns one persistent React root and one SyTUI session. React
owns state, effects and component evaluation; the native host owns layout,
input routing and terminal output. Keep raw mode, process signals, terminal
restoration and stdin parsing out of nested components.

## Choose an owner

Use `run(element, options)` from `sytui`. It owns the process boundary: it
installs the default `SIGINT`/`SIGTERM` handlers, restores the terminal and
releases Kitty images on a signal or fatal failure, re-raises a terminating
signal after cleanup, and returns a handle `{ exit(), waitUntilExit(),
rerender(element) }`. `waitUntilExit()` resolves with the run receipt. An
embedding that must keep process signals sets
`advanced.interrupts.signalPolicy: "caller"`. A component exits the app with
`useApp().exit()` from `@sytui/react`; there is no other close path.

```tsx
import { run } from "sytui";
import { Text } from "@sytui/react";

await run(<Text text="ready" />).waitUntilExit();
```

Configure `jsxImportSource: "@sytui/react"`; see
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).
Do not create a second root or terminal renderer around this app.

## A run from start to close

```text
run -> mount React tree
    |
start host -> initial frame
    |
run loop: React state -> scene -> layout -> frame -> route-scoped output
    |                        ^                      |
input events ----------------+----------------------+
    |
useApp().exit() / handle.exit() -> unmount React -> restore owned modes -> receipt
```

The returned handle exposes:

- `exit()` as an idempotent close operation;
- `waitUntilExit()` to await the run receipt, or the run failure;
- `rerender(element)` to replace the rendered tree.

Typed keyboard, pointer, focus and resize dispatch and frame stepping belong to
`@sytui/testing` and the in-repo harness, not the application contract.

Exiting releases React effects, subscriptions and root-owned action leases.
A construction failure also unmounts the React tree and rejects `waitUntilExit()`. A caller-supplied action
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

Input callbacks update React state; the host repaints in its next frame. Do
not await cleanup from the callback being processed; call `useApp().exit()` and
await `waitUntilExit()` outside it.

Define semantic commands once in the keymap and use the same registry for
keyboard, visible legends and command-palette rows. A pending multi-stroke
route has a bounded timeout; show its `pendingDisplay` and offer Escape as the
safe cancellation path. Do not parse escape sequences in a component.

## External stores

`run` is the only application entry point. An
external store or controller is read with `useSyncExternalStore`: the component
subscribes while mounted and never disposes the store; its owner does so after
the app closes.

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
