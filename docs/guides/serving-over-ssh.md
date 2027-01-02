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

Each session keeps its own drag and drop, focus, clipboard route and terminal loans, and uses neither
the clipboard, tmux, browser and signals of the server nor its terminal settings. Sessions still share
one process: its memory, its CPU, its file access and a crash. For people who do not trust each other,
use [one process per login](#one-process-per-login).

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

Pass **both** streams. With only `output` the app reads the server's own terminal, and counts as an app
on it even with `remote: true`.

What the channel must provide:

- `setRawMode`: a function that does nothing is right, because SSH already sends raw bytes. Without it
  the app takes the plain-text route.
- `isTTY`, `columns` and `rows`; on a window change set the new size and emit `resize`.
- Your own `error` listener on the channel. SyTUI removes its listeners when the app ends, and an
  `error` nobody hears ends the process.

### What a session has of the server

An app whose input and output are both yours is not on the server's terminal, so it uses nothing of it:

- **Clipboard.** No `tmux` and no clipboard program runs for the session. Copying needs a terminal the
  process owns, so `useClipboard().write()` settles with `ok: false`: show the text for the person to
  select in their own terminal instead. Paths in a paste come back with `local: false`, and the server
  does not look them up.
- **Links.** A press on a link opens no browser. Where the person's terminal is known to support it, links
  are written as OSC 8 hyperlinks, which that terminal opens itself. Handle a press with `onOpenLink`
  of `Markdown` or an `onPress` of `Link`. `hyperlinks: true` writes them for every terminal.
- **Signals.** The app listens to no signal and no uncaught error of the process, and Ctrl+Z is an
  ordinary key. `interrupts.process`, `interrupts.jobControlSource` or `signalPolicy: "owned"` ask for them.
- **Settings.** `TERM`, `COLORTERM`, `TMUX`, `NO_COLOR`, the locale and the `SYTUI_*` preferences of the
  server do not count. Pass what the client sent: `environment.term`, `environment.colorTerm`, `locale`
  and `styleEnvironment`. Settings of the whole program do count: `SYTUI_LOG`, `SYTUI_PROFILE`,
  `SYTUI_ESCAPE_TIMEOUT_MS`, `SYTUI_SHIFT_CLICK`, `SYTUI_FILE_LINKS` and the configuration file.

Terminal streams (`ReadStream` and `WriteStream` of `node:tty`) that you open on the server's own
terminal, `/dev/tty` or on Windows `CONIN$` and `CONOUT$`, are recognised, and the app then uses all
of the above. A wrapper around both streams is not: set `remote: false` for it. `remote: true` always
makes the app a guest. With `SYTUI_LOG=warn` the app logs `app.terminal_unknown` when both streams say
they are terminals, neither is known and `remote` is left out.

With `signalPolicy: "caller"` your server owns the process. Handle `uncaughtException` and `SIGTERM`
yourself: without that, one uncaught error ends every session. Sessions share one process, its memory
and its CPU, and nothing limits how much one session uses. Read the [threat model](../threat-model.md)
before you accept people you do not trust.
