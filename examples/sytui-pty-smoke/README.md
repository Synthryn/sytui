# SyTUI POSIX PTY smoke

This private example mounts a small application through the native-backed
public `sytui` facade and drives it inside a real POSIX pseudo-terminal. It is
intentionally separate from any product application and imports only public
SyTUI packages.

The smoke verifies that terminal frames reach PTY output, keyboard actions and
resize events reach the public interaction surface, split escape sequences are
handled, and each exit path restores terminal modes. It covers `q`, raw
Ctrl-C, canonical EOF, a split-byte arrow, a split OSC reply, and suspend-like
teardown.

## Run

From the repository root, build the native-backed package closure and run the
Node and Bun PTY suites:

```sh
npm run build
npm --prefix examples/sytui-pty-smoke run test:node
npm --prefix examples/sytui-pty-smoke run test:bun
```

`npm run test` runs the native public-facade smoke under Node; `npm run test:bun`
runs the same cases under Bun. Both tests prefer `node-pty`; when it is
unavailable they try the system `expect` command and then `script` as real-PTY
fallbacks. On a supported POSIX runtime, a missing real-PTY primitive fails the
check; unsupported runtimes and non-POSIX hosts report a clear skip rather than
pretending that pipes are a PTY.

The packed boundary check installs the public `sytui` facade and its native
runtime closure from local archives, then verifies the PTY consumer has no
private package import:

```sh
npm --prefix examples/sytui-pty-smoke run pack:install:node
npm --prefix examples/sytui-pty-smoke run pack:install:bun
```

The Expect fallback synchronizes input on completed frames and checks the
replayed terminal screen, not raw text runs: delta frames can omit unchanged
spaces between changed words.

With `node-pty`, the packed check also replaces an application root with a public
`ConfirmDialog`, sends raw Escape, verifies cancellation, then sends Quit.
It checks termios readback, mouse/paste/alternate-screen teardown, and input
listener cleanup. The same regression runs in the facade's focused PTY suite:

```sh
npm --workspace=sytui run test:native-selection:pty
```

Windows runners use the equivalent ConPTY check:

```sh
npm --prefix examples/sytui-pty-smoke run pack:conpty:node
npm --prefix examples/sytui-pty-smoke run pack:conpty:bun
```

The package is private smoke-test material and is not a public compatibility
promise.
