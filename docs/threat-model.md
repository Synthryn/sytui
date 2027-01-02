# Threat model

What SyTUI protects, what it does not, and what leaves your machine. It describes the current source of the library.
An app built on SyTUI adds its own risks, which this page does not cover.

## What is trusted

SyTUI is a library inside your Node process. It is not a sandbox.

- **Your app and its dependencies** run with all of your user's rights.
- **Your environment** is trusted: `PATH` decides which `tmux` and `gsettings` run, and `SYTUI_*`
  [variables](reference/environment.md) change how an app behaves.
- **The terminal**, and everything that can write to its input (a remote host, a multiplexer), is trusted to report keys
  and replies truthfully.
- **Text your app draws** is not assumed to be safe. The sections below say how far that goes.

## What leaves the machine

SyTUI's own source opens no network connection. It has no update check, telemetry, crash reporting or font download.
Installing the package runs no install script and downloads nothing beyond the packages npm resolves.

Data can still leave through these routes:

- **The terminal.** Everything drawn is sent to it, over SSH if that is how you connect.
- **The clipboard.** Copying sends the text to the terminal (OSC 52) or to the tmux paste buffer. Selecting text can copy
  it too (`copyOnSelect`, `auto` by default).
- **Notifications and the window title.** Their text goes to the terminal, which may show it outside the window.
- **Programs you start** through `TerminalSurface` have whatever network access your user has.
- **`sytui dev` with `SYTUI_DEVTOOLS=1`** loads `react-devtools-core` from your project and connects it to a DevTools
  server, by default on this machine. Do not use it with data you would not show in DevTools.

Inside the machine, **an app with a console** answers the programs of your user. An app has one under `sytui dev` or
with `SYTUI_CONSOLE=1`, when it runs on its process's own terminal. Programs the app starts inherit that variable,
except in a `TerminalSurface`.

- On macOS and Linux it answers through a socket in `/tmp/sytui-<user number>`. Only you and root can open it.
- On Windows it answers through a named pipe. Any account can find the pipe and connect, possibly also from another
  computer over Windows file sharing, but gets no content without the secret in a file under `%LOCALAPPDATA%`. Only you,
  the system and the administrators can read that file. In one rare case a service can act as the user who runs `sytui`.
- It tells what the app printed and shows, and also hidden elements, the names of classes and components, file paths in
  error stacks, the times of frames, waiting input, and pictures as they are.
- No request changes the app, but each answer takes some of its time. An app with a console also keeps `shift+f12` for
  itself.
- Passwords are taken out only as far as they can be recognised, and pictures are not searched for secrets.

See [who can read it](guides/debugging.md#who-can-read-it).

## Programs SyTUI runs

- `tmux`, inside tmux, to ask about the terminal and to fill the paste buffer. Where images pass through tmux, the app
  also adds a hook to the tmux server while it runs, so that an attaching client gets a redraw.
- `/usr/bin/tput`, to read terminal capabilities.
- `defaults` on macOS, `gsettings` on Linux and the PowerShell of the Windows folder, to read accessibility preferences.
- `/bin/sh`, to print held error output if the app dies, and to kill a `TerminalSurface` child that ignores a hangup.
- `cmd.exe` on Windows, from the system folder, when the `command` of a `TerminalSurface` is a batch file. Arguments it
  could run as commands are refused.
- `ps`, when job control is on, to find the processes to stop with the app.
- `wl-paste`, `xclip`, `pbpaste` or PowerShell, when a clipboard read passes `localHelper: true`.
- PowerShell on Windows, from the system folder, to check who may use the folder of apps with a console: each such app
  starts it once, again at each restart by `sytui dev`, and so do `sytui apps`, `console`, `inspect`, `screen` and
  `frames` when they find the file of an app.
- `open`, `xdg-open` or the `rundll32` of the Windows folder, when a person presses a web or mail link the app does not handle.
- `sytui dev` and `sytui test` build and run your project's code, with your project's `esbuild`.

An app on streams of its own, such as an SSH channel, starts neither `tmux` nor a clipboard program, preference lookup or
opener; see [Serve an app over SSH](guides/serving-over-ssh.md).

A `TerminalSurface` child **inherits your app's whole environment**, including any keys or tokens in it. Only the
variables that identify the outer terminal are changed, and `SYTUI_CONSOLE` is removed. Its control sequences never
reach your terminal. Its window title, bell and clipboard writes (OSC 52) go to the `onTitle`, `onBell` and
`onClipboardWrite` handlers your app gives the surface, and are dropped without one; a clipboard query is ignored, and
links and other string sequences are discarded. A handler that copies what it receives lets the child fill your
clipboard.

## Files SyTUI writes

- **Logs**, only when `SYTUI_LOG` or the app configuration asks. The default place is your user's state directory, the
  file is created for you alone, and a symbolic link at the path is refused. On Windows neither holds: the file has
  the access rights of its folder, and links are followed. A log can contain what your app printed to stderr and the
  messages of its errors, so read it before you share it.
- **A style cache**, readable by you alone and ignored if another user could have written it. On Windows only its place is checked: it must lie in your `AppData\Local`.
- **Stored unmasked:** held error output, as it was written; profile records, with component names
  and timings; and in the log, besides metadata, any text written to stderr during a run, messages of errors, and the
  file paths of their stacks.
- **The place of an app with a console**, in `/tmp/sytui-<user number>`: a socket, and a file with the app's name, folder
  and command without its arguments. On Windows it is one file, in `%LOCALAPPDATA%\sytui\console`, which also holds the
  name of the app's pipe and its secret. They go when the app ends; the empty folder stays. After a crash or a kill, and
  on Windows after a restart by `sytui dev`, they stay, still closed to other users, until the next app with a console
  starts or a command such as `sytui apps` runs.
- **Temporary files** for held error output and, on some graphics routes, for passing images to the terminal.

## Text from outside

**Drawn by SyTUI.** Control characters and direction controls in element text are drawn as visible escapes, so they
cannot send commands to the terminal. Window titles and notifications have control characters removed.

**Links** are written only for `http`, `https`, `mailto` and local `file` addresses without control characters, spaces,
direction controls or tag characters. `http(s)` addresses with a user name are refused, and so are invisible characters
in a host or a `mailto` address.

**`console.log` and stderr.** Only the split footer filters them, as they are written above the footer: title,
clipboard, link and other string sequences are dropped, and only a limited set of cursor and style sequences passes. In
the other screen modes they are not filtered.

**The embedded terminal** interprets its child's output itself and draws the result.

## Known limits

Do not rely on SyTUI for these today. Where you show text that someone else controls, for example a command the user is
asked to approve, clean it first.

- **A line can be hidden.** A carriage return, vertical tab, form feed, U+0085, U+2028 or U+2029 inside a line hides the
  rest of that line. Replace them before drawing.
- **Invisible and look-alike characters are drawn as they are**, apart from the controls named above.
- **Unfiltered output.** On the main screen, output goes straight to the terminal. On the alternate screen it is held
  and printed as it was written once the app leaves, and so is error output held until exit. Writes that bypass Node's
  streams (`fs.writeSync`, native code, other processes) are never filtered. The split footer keeps direction controls.
- **A link's label need not match its target.** What opens on a click is up to your terminal. A `file:` address is a link only with
  `SYTUI_FILE_LINKS=1`; it can then name any file on this machine.
- **Terminal replies are not authenticated.** They are recognised by their shape. The graphics check starts at a random
  identifier in every process, but replies that carry no identifier can be imitated by input, and input typed before
  the app opened the terminal is read like any other.
- **Pasted file paths** are checked for control characters before a `file://` address is decoded, so an encoded control
  character can be in the returned path. Validate paths before you use them.
- **Ctrl+C can be swallowed** for up to a second after an unterminated control string
  ([issue 3](https://github.com/Synthryn/sytui/issues/3)).
- **The native add-on's checksum ships in the same package.** It catches a damaged install, not a package that someone
  replaced.

## Serving over SSH

An app served to other people runs their keystrokes in your process or in a process of yours. See
[Serve an app over SSH](guides/serving-over-ssh.md).

## Reporting

Report vulnerabilities privately, as [SECURITY.md](https://github.com/Synthryn/sytui/blob/master/SECURITY.md) says.
