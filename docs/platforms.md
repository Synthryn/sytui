# Platforms

Releases build native packages for four platforms: `@synthryn/sytui-darwin-arm64`, `-darwin-x64`,
`-linux-x64-gnu` and `-linux-arm64-gnu`. Building a package is not testing it:
this page says what has been tested. "No" means nobody has run it.

## Native packages

| Platform          | Built | Tested                                          | Terminal runs                     |
| ----------------- | ----- | ----------------------------------------------- | --------------------------------- |
| `linux-x64-gnu`   | Yes   | Unit, PTY, Node 22 and Bun runtime suites in CI | SSH session to Debian 13          |
| `darwin-arm64`    | Yes   | By hand                                         | Kitty 0.49.2 and Ghostty 1.3.1    |
| `darwin-x64`      | Yes   | No                                              | None                              |
| `linux-arm64-gnu` | Yes   | No                                              | None                              |
| Linux musl        | No    | No                                              | None                              |
| Windows           | No    | No (WSL2 is not tested)                         | None (see the WezTerm rows below) |

An untested platform may work or may not.

## The Windows console

The app puts back the console's input mode, output mode and output code page when it ends:
normally, through `process.exit()`, when its window is closed, and when a selection or a held
scroll bar keeps the classic console from taking output at exit.

A process that is stopped from outside (Task Manager, `Stop-Process`, `taskkill /F`), aborted (for
example when Node runs out of memory) or ended by a native fault runs no code, so the console may
keep raw mode and code page 65001. `chcp 437` (use the number `chcp` showed before) puts the code
page back; a new tab or window starts clean. None of this has been run on a Windows PC yet.

## Terminals and routes

The route (Kitty graphics or cells) is chosen from what the terminal answers, never from its
name. This table lists the terminals someone has actually run.

| Terminal and host                            | Route          | Result                                                                                                    |
| -------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------- |
| Kitty 0.49.2, macOS arm64                    | Kitty graphics | Pass: images upload, draw and clean up; pixels checked.                                                   |
| Ghostty 1.3.1, macOS arm64                   | Kitty graphics | Pass, same checks as Kitty.                                                                               |
| SSH session to Debian 13 (Node 22.22.1)      | Kitty graphics | Pass: images draw and clean up after a resize; the cell fallback works.                                   |
| WezTerm 20240203 on Windows 11, over SSH     | Cell           | Draws cells. The app ran on macOS, so this covers the terminal, not a Windows app.                        |
| WezTerm 20240203 through ConPTY              | Cell           | Draws cells: the replies to the graphics query do not reach the app through ConPTY.                       |
| tmux 3.7c over Kitty 0.48.1, macOS arm64     | Cell           | Byte capture only: no graphics by default. With `allow-passthrough on` they are forwarded (experimental). |
| Zellij 0.45.1 over Kitty 0.48.1, macOS arm64 | Cell           | Byte capture only: the graphics query is answered, but placement is refused, so cells are used.           |
| screen                                       | Cell           | Not recorded.                                                                                             |
| Any other terminal                           | Cell           | Not tested. Its layout equals the Kitty route.                                                            |

tmux can opt in to Kitty graphics (see [Getting started](getting-started.md#tmux)); screen and Zellij
always use cells.

See [Limitations](limitations.md) for what the cell route cannot draw and
[Environment variables](reference/environment.md) for the settings that force a route.
