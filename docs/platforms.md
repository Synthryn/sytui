# Platforms

npm carries native packages for four platforms: `@synthryn/sytui-darwin-arm64`,
`-darwin-x64`, `-linux-x64-gnu` and `-linux-arm64-gnu`. Publishing a package is not the same as
testing it. This page says, per platform and per terminal, what has been tested. A blank or "No"
means nobody has run it.

## Native packages

| Platform          | On npm | Tested                                            | Terminal runs                     |
| ----------------- | ------ | ------------------------------------------------- | --------------------------------- |
| `linux-x64-gnu`   | Yes    | Unit, PTY, Node 22 and Bun runtime suites in CI   | SSH session on Debian 13          |
| `darwin-arm64`    | Yes    | By hand                                           | Kitty 0.49.2 and Ghostty 1.3.1    |
| `darwin-x64`      | Yes    | No                                                | None                              |
| `linux-arm64-gnu` | Yes    | No                                                | None                              |
| Linux musl        | No     | No                                                | None                              |
| Windows           | No     | No (WSL2 is the intended route; it is not tested) | None (see the WezTerm rows below) |

An untested platform may work or may not.

## Terminals and routes

The route (Kitty graphics or cells) is chosen from what the terminal answers, never from its
name. This table lists the terminals someone has actually run.

| Terminal and host                             | Route          | Result                                                                                                                                |
| --------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Kitty 0.49.2, macOS arm64                     | Kitty graphics | Pass: images upload, draw and clean up; pixels checked.                                                                               |
| Ghostty 1.3.1, macOS arm64                    | Kitty graphics | Pass, same checks as Kitty.                                                                                                           |
| SSH session to Debian 13 (Node 22.22.1)       | Kitty graphics | Pass: images draw and clean up after a resize; the cell fallback works.                                                               |
| WezTerm 20240203 on Windows 11 (app on a Mac) | Cell           | Draws cells. The app ran on the Mac over WezTerm's SSH client, so this covers the terminal, not a Windows app.                        |
| WezTerm 20240203 through ConPTY               | Cell           | Draws cells: the replies to the graphics query do not reach the app through ConPTY.                                                   |
| tmux, screen, Zellij                          | Cell           | Not recorded. tmux can opt in to Kitty graphics (see [Getting started](getting-started.md#tmux)); screen and Zellij always use cells. |
| Any other terminal                            | Cell           | Not tested. Its layout equals the Kitty route.                                                                                        |

See [Limitations](limitations.md) for what the cell route cannot draw and
[Environment variables](reference/environment.md) for the settings that force a route.
