# Serve an app over SSH

SyTUI ships no server package. There are two ways to serve an app.

## One process per login

Let the system's SSH server run the app with a forced command. In `sshd_config`:

```sshconfig
Match User app
    ForceCommand /usr/bin/node /srv/app/main.js
    PermitTTY yes
```

The person connects with `ssh app@host`. The app sees an ordinary terminal, so it takes Kitty
graphics when the person's terminal answers for them (an SSH session to Debian 13 was tried: see
[Platforms](../platforms.md)). Users, keys and limits are those of your SSH server, and each login is
its own process. This recipe was not run against this version.

## One process, many channels

Use this only for sessions that all belong to the same person. To serve different people, use
[one process per login](#one-process-per-login): one process for several people is not supported
yet.

A server that accepts SSH itself (for example with the `ssh2` package) passes each channel to `run`.
This draws character cells only: the pixel route needs a terminal the process owns. With
`SYTUI_LOG=info` the app logs `sytui.native.session-skipped` with the option that caused it.

```tsx
import { run, type SytuiInputStream, type SytuiOutputStream } from "@synthryn/sytui";

export function serve(
  channel: SytuiInputStream & SytuiOutputStream,
  pty: { readonly term: string; readonly columns: number; readonly rows: number },
) {
  return run(<span>hello</span>, {
    advanced: {
      input: channel,
      output: channel,
      remote: true,
      interrupts: { signalPolicy: "caller" },
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        term: pty.term,
        dimensions: { columns: pty.columns, rows: pty.rows },
      },
    },
  });
}
```

What the channel must provide:

- `setRawMode`: a function that does nothing is right, because SSH already sends raw bytes. Without it
  the app takes the plain-text route.
- `isTTY`, `columns` and `rows`; on a window change set the new size and emit `resize`.
- Your own `error` listener on the channel. SyTUI removes its listeners when the app ends, and an
  `error` nobody hears ends the process.

With `signalPolicy: "caller"` your server owns the process. Handle `uncaughtException` and `SIGTERM`
yourself: without that, one uncaught error ends every session. Sessions share one process, its memory
and its CPU, and nothing limits how much one session uses. Read the [threat model](../threat-model.md)
before you accept people you do not trust.
