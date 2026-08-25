# SyTUI POSIX PTY smoke

This private example mounts a small application through the public `sytui`
facade and drives it inside a real POSIX pseudo-terminal. It is intentionally
separate from any product application and imports only public SyTUI packages.

The smoke verifies that terminal frames reach PTY output, keyboard actions and
resize events reach the public interaction surface, split escape sequences are
handled, and each exit path restores terminal modes. It covers `q`, raw
Ctrl-C, canonical EOF, a split-byte arrow, a split OSC reply, and suspend-like
teardown.

## Run

Build the SyTUI package `dist` directories first, then run:

```sh
npm run test
```

The test prefers `node-pty`; when it is unavailable it tries the system
`expect` command and then `script` as real-PTY fallbacks. On unsupported hosts,
or hosts without a usable PTY primitive, it reports a clear skip rather than
pretending that pipes are a PTY.

The package is private smoke-test material and is not a public compatibility
promise.
