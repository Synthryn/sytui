# SyTUI agent console

This is a small, independent SyTUI consumer. It composes the public facade,
the React catalogue, and deterministic testing roots into an agent-console
surface, authored as one React root:

- streamed Markdown and code transcript entries with bounded tail materialization
- an external-product fixture using the public `AgentStream` and `ApprovalQueue` components
- a lazy 10,000-row activity list
- responsive table, multiline editor, command palette, confirmation dialog, and status bar
- keyboard and pointer command bindings that share one action map

Build and run the focused checks from this directory:

```sh
npm run build
npm run test
npm run check
```

The runtime smoke is available on both supported runtimes:

```sh
npm run smoke:node
npm run smoke:bun
```

The package check also installs the example and its native runtime closure from
local archives in a fresh offline consumer. It uses an isolated `HOME` and npm
cache, records the producer revision and archive SHA-256 values, and verifies
that every public import resolves inside the consumer's `node_modules` rather
than a workspace link or repository `dist`. Run that boundary check directly
when validating a packed application:

```sh
npm run pack:install:node
npm run pack:install:bun
```

`createReactApp` owns the application lifecycle and the React root. Controllers
(transcript, table, editor, palette, dialog, activity) stay caller-owned; a small
store merges their notifications into `useSyncExternalStore`, so a burst of
stream chunks renders once. Stream delivery is batched into bounded transcript
updates while the controller retains only its configured entry and byte limits.

The example intentionally imports only `@sytui/react`, `sytui`, `sytui/ui`
(controllers and action helpers), and `@sytui/testing`. It does not require a provider, credential, terminal binary,
or network connection for its headless tests.
