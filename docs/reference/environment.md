# Environment variables

Generated from the source by `scripts/docs/reference.mjs`; descriptions live in
`docs/reference/environment-notes.json`. Variables used only by tests, benchmarks,
CI and release tooling (`SYTUI_TEST_*`, `SYTUI_QUAL_*`, `SYTUI_BENCH_*`, `SYTUI_GNU_*`,
`SYTUI_NATIVE_*`, `SYTUI_CI_*`, `SYTUI_CHECK_*`) are maintainer-only and not listed.

| Variable | Read by | Values | Default | Effect |
| --- | --- | --- | --- | --- |
| `SYTUI_LOG` | typescript | `<level>[,file=<path>]`; level `error` to `trace`, or `off` | off | Writes JSONL diagnostics to the file, by default in the user state directory. The TypeScript side merges it with the app configuration and passes the result to the native session. |
| `SYTUI_PROFILE` | typescript | `1`, `0`, a frame budget in milliseconds, or `file=<path>` | off | Turns the developer profiling overlay on. |
| `SYTUI_LINEAR` | - | `1`, `0`, `true`, `false` | off | Linear mode for terminal screen readers: nothing is drawn, and focus changes, live region text and the name and description or text of a dialog that opens are written as plain lines. `run({ linear })` overrides it. |
| `SYTUI_RENDERER` | typescript | `auto`, `cell`, `kitty` | `auto` | `cell` forces the cell renderer; `kitty` opts in to Kitty graphics behind tmux. The app configuration passes its own choice to its session. |
| `SYTUI_ESCAPE_TIMEOUT_MS` | typescript | positive whole milliseconds | 50; 1000 where the Kitty keyboard protocol is on | How long a lone Escape byte waits for the rest of a key sequence. Raise it over a slow SSH link when arrow or function keys turn into Escape and letters. |
| `SYTUI_FILE_LINKS` | rust, typescript | `1` | off: a `file:` address is plain text | Writes local `file:` addresses as links. A click then opens whatever the address names on the machine of the terminal. |
| `SYTUI_SHIFT_CLICK` | rust, typescript | `1` | off: the terminal keeps Shift+click for its own selection | Asks the terminal to report Shift+click to the app (XTSHIFTESCAPE), so it extends a selection in a text field. Shift then no longer selects terminal text. xterm and Ghostty honour it; Kitty cannot be changed. |
| `SYTUI_HIDDEN_TEXT` | rust | `1` | off | Puts the words of text drawn as pictures into the cells under them, unseen, so the terminal's own selection and copy find them. Works where the terminal answers Kitty's text sizing query, and never inside tmux. See [Text drawn as pixels](../limitations.md#text-drawn-as-pixels). |
| `SYTUI_LAYOUT` | typescript | `cells`, `pixels` | `cells` | `pixels` places boxes at their CSS pixels instead of on whole cells where Kitty graphics draw the text. |
| `SYTUI_TEXT` | typescript | `pixel`, `terminal` | `pixel` | `terminal` draws all text with the terminal's font, also over Kitty graphics, which sends far fewer bytes over a slow link. |
| `SYTUI_COLOR_SCHEME` | typescript | `dark`, `light` | what the terminal reports | Picks the colour scheme. `run()` and app options rank above it. |
| `SYTUI_CONTRAST` | typescript | `more`, `less`, `no-preference` | the desktop setting, else no preference | Drives the `contrast-more:` and `contrast-less:` variants. |
| `SYTUI_REDUCED_MOTION` | - | `1`, `0`, `true`, `false` | the desktop setting, else off | Stops animations; drives the `motion-reduce:` variant. |
| `SYTUI_SCREEN_READER` | - | `1`, `0`, `true`, `false` | off | Draws every character as terminal text a screen reader can reach: the cell renderer, ASCII borders and icons, and no animations. |
| `SYTUI_LOCALE` | typescript | BCP 47 tag | derived from `LC_ALL`, `LC_MESSAGES`, `LANG` | Locale components format with. |
| `SYTUI_GRAPHICS` | rust, typescript | `kitty` | unset | Declares that the terminal behind tmux shows Kitty graphics. It also asks for them in a Rex before 1.0.1, which stays on the cell renderer without it or `SYTUI_RENDERER=kitty`. |
| `SYTUI_IMAGE_COLOR_SPACE` | rust | `srgb`, `display-p3` | Display P3 on Ghostty on macOS, otherwise sRGB | Color space of uploaded image samples. |
| `SYTUI_SETTLED_FD` | typescript | a file descriptor, 3 or above | unset | The app writes the line `settled` to it once its first screen is final: pictures proven or ruled out, the screen painted and no image upload outstanding. For recorders. |
| `SYTUI_DEV` | typescript | `1` | unset | Set by `sytui dev` on the app it restarts; apps can read it to know they run under the dev command. |
| `SYTUI_CONSOLE` | typescript | `1` or `0` | `1` under `sytui dev`, otherwise `0` | With `1`, `sytui apps`, `console`, `inspect`, `screen` and `frames` can read what the app on the process's own terminal prints, shows and does. Only programs of the same user can, and those of the computer's administrators and of the system itself. Programs the app starts inherit it, except in a `TerminalSurface`. On Windows the app starts Windows PowerShell once, beside its own start, to check who may read its folder. |
| `SYTUI_DEVTOOLS` | typescript | `1` | unset | With `sytui dev`, `1` or a port connects react-devtools-core to the child. |
| `NO_COLOR` | typescript | any non-empty value | unset | Removes colour and, unless `SYTUI_RENDERER` is set, selects the cell renderer: pictures and pixel text are not drawn. |
| `TERM` | rust, typescript | terminal name | unset | Capability evidence and terminal identity (`xterm-kitty`, `xterm-ghostty`, `foot`, `alacritty`, `wezterm`, `tmux*`, `screen*`); `TERM=dumb` disables control sequences. |
| `TERMINFO` | typescript | path | unset | First terminfo directory searched to prove cursor addressing for `TERM`. |
| `TERMINFO_DIRS` | typescript | colon-separated paths | unset | Terminfo directories searched after `TERMINFO` and `~/.terminfo`. |
| `COLORTERM` | rust, typescript | `truecolor`, `24bit`, ... | unset | Color depth evidence. |
| `FORCE_COLOR` | rust | `3`; other values are ignored | unset | States that the terminal shows 24-bit colour, also under GNU screen. |
| `TERM_PROGRAM` | rust, typescript | terminal program name | unset | Terminal identity evidence for capability decisions and `useEnvironment()`; `tmux` names the multiplexer, not the terminal; `rex` names Rex. |
| `TERM_PROGRAM_VERSION` | rust, typescript | version | unset | tmux version evidence: hyperlinks are forwarded from tmux 3.4. In Rex, whether it is a version that draws pictures, until it has answered. |
| `LC_ALL` | rust, typescript | locale such as `de_DE.UTF-8` | unset | First choice for the locale and the character-set evidence. |
| `LC_CTYPE` | rust, typescript | locale | unset | Character-set evidence. |
| `LC_MESSAGES` | typescript | locale | unset | Locale fallback after `LC_ALL`. |
| `LANG` | rust, typescript | locale | unset | Locale fallback after `LC_ALL` and `LC_MESSAGES`; `C` and `POSIX` mean no locale. |
| `XDG_STATE_HOME` | rust, typescript | path | `$HOME/.local/state` | Base directory of the default log file. |
| `HOME` | rust | path | unset | Fallback for the default log directory. |
| `LOCALAPPDATA` | rust, typescript | path | set by Windows | Windows only: base directory of the default log file, and of the folder in which `sytui apps` finds running apps. |
| `PATH` | rust | folders, separated by `;` | set by Windows | Windows only: where a `TerminalSurface` looks for a `command` without a path. Folders that are not absolute are skipped. |
| `PATHEXT` | rust | file endings, separated by `;` | set by Windows; `.COM;.EXE;.BAT;.CMD` when unset | Windows only: the endings a `TerminalSurface` tries for a `command`, in this order. Endings other than those four are skipped. |
| `SSH_TTY` | typescript | path | unset | Present for an allocated remote terminal: the session is routed as SSH. `SSH_CONNECTION` alone does not count. |
| `TMUX` | rust, typescript | non-empty | unset | Marks a tmux session until the terminal's version reply says that it is not tmux (a window opened from a tmux shell only inherits the variable). Kitty graphics behind tmux need `SYTUI_RENDERER=kitty` or `SYTUI_GRAPHICS=kitty`. |
| `TMUX_PANE` | rust | tmux pane id, such as `%3` | unset | Set by tmux. With Kitty graphics declared behind tmux, names the pane whose clients are checked for image support; unset, tmux picks its current pane. |
| `STY` | typescript | non-empty | unset | Marks a GNU screen session; 24-bit color is off, whatever `COLORTERM` says. |
| `ZELLIJ` | typescript | non-empty | unset | Marks a Zellij session. |
| `MOSH_CONNECTION` | - | non-empty | unset | With `MOSH_IP` and `MOSH_PORT`, marks mosh, which drops clipboard and notification sequences: they are never wrapped for a multiplexer. |
| `MOSH_IP` | - | non-empty | unset | See `MOSH_CONNECTION`. |
| `MOSH_PORT` | - | non-empty | unset | See `MOSH_CONNECTION`. |
| `NODE_ENV` | typescript | `production` | unset | Switches development-only warnings off. |
| `SSH_CONNECTION` | typescript | non-empty | unset | `useEnvironment()` reports an SSH session (inferred) when it is set and `SSH_TTY` is not. |
| `SSH_CLIENT` | - | non-empty | unset | `useEnvironment()` reports an SSH session (inferred) when it is set and `SSH_TTY` is not. |
| `ZELLIJ_SESSION_NAME` | - | session name | unset | Marks a Zellij session, as `ZELLIJ` does, for `useEnvironment()`. |
| `HERDR_PANE_ID` | - | non-empty | unset | Marks a Herdr pane; `useEnvironment()` reports the Herdr multiplexer and `copyOnSelect: "auto"` leaves copying to it unless text is drawn as pictures. |
| `HERDR_WORKSPACE_ID` | - | non-empty | unset | Marks a Herdr workspace, as `HERDR_PANE_ID` does. |
| `CMUX_SURFACE_ID` | - | non-empty | unset | Marks a cmux surface; `useEnvironment()` reports the cmux multiplexer. |
| `CMUX_WORKSPACE_ID` | - | non-empty | unset | Marks a cmux workspace, as `CMUX_SURFACE_ID` does. |
| `REX_BLOCK` | - | non-empty | unset | Marks a Rex block; `useEnvironment()` reports Rex as terminal and multiplexer. |
| `REX_SESSION` | - | non-empty | unset | Marks a Rex session; `useEnvironment()` reports the Rex multiplexer and `copyOnSelect: "auto"` leaves copying to it unless text is drawn as pictures. |
| `REX_SERVER` | - | non-empty | unset | Marks a Rex session, as `REX_SESSION` does. |
| `KITTY_WINDOW_ID` | - | non-empty | unset | Terminal identity evidence: Kitty. Behind a multiplexer or SSH it may name the terminal that started the session, so it is only inferred there. |
| `GHOSTTY_RESOURCES_DIR` | - | path | unset | Terminal identity evidence: Ghostty. |
| `WEZTERM_PANE` | - | non-empty | unset | Terminal identity evidence: WezTerm. |
| `WEZTERM_EXECUTABLE` | - | path | unset | Terminal identity evidence: WezTerm. |
| `ITERM_SESSION_ID` | - | non-empty | unset | Terminal identity evidence: iTerm2. |
| `LC_TERMINAL` | typescript | terminal name | unset | `iTerm2` is terminal identity evidence for iTerm2, and survives SSH where `TERM_PROGRAM` does not. |
| `ALACRITTY_SOCKET` | - | path | unset | Terminal identity evidence: Alacritty. |
| `WT_SESSION` | - | non-empty | unset | Terminal identity evidence: Windows Terminal; turns on 24-bit color, also inside WSL. |
| `KONSOLE_VERSION` | - | version | unset | Terminal identity evidence: Konsole. |
| `VTE_VERSION` | typescript | version | unset | Terminal identity evidence: a VTE terminal such as GNOME Terminal. |
| `SYTUI_WRITE_RETRY_MS` | rust | milliseconds | no limit; 1500 at exit | How long a write waits for a terminal that takes no bytes; every drained byte renews the wait. Unset, frames, probes, setup and controls wait until the terminal reads again, and restoring at exit waits 1500. Set, it limits the first and can shorten the second, and a run that reaches it fails and restores the terminal. |
| `WAYLAND_DISPLAY` | typescript | Wayland socket name | unset | Reads the clipboard with `wl-paste` when the terminal cannot answer. |
| `DISPLAY` | typescript | X display name | unset | Reads the clipboard with `xclip` when the terminal cannot answer and `WAYLAND_DISPLAY` is unset. |
