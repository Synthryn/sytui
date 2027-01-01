# Platforms

Releases build native packages for six platforms: `@synthryn/sytui-darwin-arm64`, `-darwin-x64`,
`-linux-x64-gnu`, `-linux-arm64-gnu`, `-linux-x64-musl` and `-win32-x64`. The GNU/Linux packages
need glibc 2.28 or newer. Building a package is not testing it: this page says what
has been run. "Read" means worked out from source code or documentation, not run.

## Native packages

| Platform          | Released | Tested                                              | Terminal runs                                                      |
| ----------------- | -------- | --------------------------------------------------- | ------------------------------------------------------------------ |
| `linux-x64-gnu`   | Yes      | Unit, PTY, Node 22 and Bun runtime suites in CI     | Kitty 0.32.2 and 0.51.1 (X11, software GL), SSH to Debian 13, WSL2 |
| `darwin-arm64`    | Yes      | By hand                                             | Kitty 0.49.2 and 0.51.1, Ghostty 1.3.1                             |
| `darwin-x64`      | Yes      | Not yet: the unit suite is planned                  | None                                                               |
| `linux-arm64-gnu` | Yes      | Not yet: the unit suite is planned                  | None                                                               |
| `linux-x64-musl`  | Yes      | A CI job builds it and draws a frame on Alpine      | None                                                               |
| `win32-x64`       | Yes      | A CI job builds and smoke-tests it; input by script | Windows Terminal, the classic console, WezTerm                     |
| Linux arm64 musl  | No       | Not checked                                         | None                                                               |
| Windows arm64     | No       | Not checked                                         | None                                                               |

An untested platform may work or may not.

## Installed size

What `npm install @synthryn/sytui react` puts on disk, measured on `darwin-arm64` with
`node scripts/check/installed-size.mjs`, which fails above 50 MB. Another platform's native module
differs by up to 3 MB.

| Part                                    |        MB |
| --------------------------------------- | --------: |
| Native package                          |     20.07 |
| `@synthryn/sytui` without it            |     15.41 |
| `react-stately`                         |      5.91 |
| `react-reconciler`                      |      1.85 |
| `@internationalized/date`               |      1.22 |
| `tailwindcss`                           |      0.79 |
| `react`, `postcss` and the smaller rest |      1.39 |
| **Total**                               | **46.63** |

## The Windows console

The app puts back the console's input mode, output mode and output code page when it ends:
normally, through `process.exit()`, when its window is closed, and when a selection or a held
scroll bar keeps the classic console from taking output at exit.

A process that is stopped from outside (Task Manager, `Stop-Process`, `taskkill /F`), aborted (for
example when Node runs out of memory) or ended by a native fault runs no code, so the console may
keep raw mode and code page 65001. `chcp 437` (use the number `chcp` showed before) puts the code
page back; a new tab or window starts clean.

The mouse and bracketed paste are on, as on the other platforms. Hover, clicks, a drag selection,
the wheel, fast typing, a two-line paste and Ctrl+C were run on Windows 11 on 2026-12-26 in Windows
Terminal, the classic console and WezTerm. The classic console pastes from its window menu
(Edit > Paste); by default it passes Ctrl+Shift+V to the app instead of pasting.

`TerminalSurface` runs programs through ConPTY on Windows 10 version 1809 or newer. The Windows CI job
runs real programs in it (output, keys, a long paste, a new size, exit codes, closing); no person has
used it on a Windows desktop yet.

## Terminals and routes

The route (Kitty graphics or cells) is chosen from what the terminal answers, with three exceptions:
xterm.js (VS Code) and Rex before 1.0.1 get cells by the name they answer with, and so does Apple
Terminal, which is known by `TERM_PROGRAM` or, over SSH, by its device attributes. Rows dated 2026-12-23 and 2026-12-24 are measurement runs made before this release; later
changes to the route have not been re-run on them.

| Terminal and host                                 | Route          | Result                                                                                                                                    |
| ------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Kitty 0.32.2 and 0.51.1, Linux, 2026-12-23        | Kitty graphics | Photographed. Scaled text (`textSizing`) needs Kitty 0.40.0 or newer.                                                                     |
| Kitty 0.49.2, macOS arm64                         | Kitty graphics | Images upload, draw and clean up; pixels checked.                                                                                         |
| Kitty 0.51.1, macOS arm64, 2026-12-25             | Kitty graphics | Chat, a sheet and a font zoom keep their pictures.                                                                                        |
| Ghostty 1.3.1, macOS arm64                        | Kitty graphics | Same checks as Kitty 0.49.2.                                                                                                              |
| Ghostty 1.4.0, macOS arm64, 2026-12-24            | Kitty graphics | Draws, and takes images through temporary files. Pictures were lost after a dragged window edge or a smaller text size; not re-run since. |
| SSH session to Debian 13 (Node 22.22.1)           | Kitty graphics | Images draw and clean up after a resize; the cell fallback works.                                                                         |
| Konsole 23.08.5                                   | Cell           | Measured: it fails the proof.                                                                                                             |
| WezTerm 20240203 on Windows 11, over SSH          | Cell           | It answers the graphics question but not the placement proof. The app ran elsewhere.                                                      |
| WezTerm 20240203 through the old Windows ConPTY   | Cell           | The graphics question is dropped on its way out.                                                                                          |
| WezTerm nightly, WSL2, 2026-12-24                 | Cell           | Does not answer placements.                                                                                                               |
| WezTerm nightly on Windows 11, 2026-12-26         | Cell           | Pictures were tried and left off: fast typing drove its memory to about 4 GB and froze its window.                                        |
| Rex 1.0.1, macOS arm64, 2026-12-30                | Kitty graphics | Photographed: text beside, over and under pictures, scrolling, a new size, a window opened later. The split footer keeps its rows.        |
| Rex 1.1.0-preview.1, Windows and WSL2, 2026-12-24 | Kitty graphics | Pixels drew correctly when asked for; they are now the default.                                                                           |
| Rex before 1.0.1                                  | Cell           | Cells by rule: not checked.                                                                                                               |
| Windows Terminal 1.25 and conhost, 2026-12-24     | Cell           | Measured from WSL2.                                                                                                                       |
| VS Code terminal, default settings                | Cell           | Complete page.                                                                                                                            |
| VS Code terminal with images on                   | Cell           | Cells by rule: it hides the text beside pictures.                                                                                         |
| Apple Terminal 2.15, macOS, 2026-12-24            | Cell           | Usable on cells; icons showed as boxes. It prints picture commands as text, so SyTUI sends it none (from the code, not re-run).           |
| tmux (3.4, 3.7c, next-3.9)                        | Cell           | No graphics by default. The opt-in is experimental: see below.                                                                            |
| Zellij 0.45.1 and 0.46.1                          | Cell           | Cells are correct. 0.46.1 accepts placements but not frame edits; SyTUI uses cells in Zellij either way.                                  |
| GNU screen 4.9.1 and 5.0.2                        | Cell           | 4.9.1 is unreadable; 5.0.2 is readable, and correct with one setting.                                                                     |
| mosh 1.4.0                                        | Cell           | Correct page in 256 colours, also after resizes.                                                                                          |
| dtach                                             | Kitty graphics | Passes everything through; the page is black after a reattach.                                                                            |
| iTerm2                                            | Not checked    | Read: expected to take the pixel route.                                                                                                   |
| Any other terminal                                | Not checked    | SyTUI asks it and uses cells unless it proves the graphics route.                                                                         |

tmux can opt in to Kitty graphics (see [Getting started](getting-started.md#tmux)). With the opt-in
SyTUI sends tmux no capability probes, and asks again after a resize or an attach whether pictures can
arrive. With `allow-passthrough on` instead of `all`, tmux drops the images sent while another window
is in front.

GNU screen 5 shows 24-bit colour with `truecolor on` and `term screen-256color` in `.screenrc`
and `FORCE_COLOR=3` for the app. SyTUI does not trust `COLORTERM` under screen: screen passes on
the outer terminal's value whether it draws those colours or not.

See [Limitations](limitations.md) for what the cell route cannot draw and
[Environment variables](reference/environment.md) for the settings that force a route.
