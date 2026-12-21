# Platforms

npm carries native packages for four platforms: `@synthryn/sytui-darwin-arm64`,
`-darwin-x64`, `-linux-x64-gnu` and `-linux-arm64-gnu`. Publishing a package is not the same as
testing it. This page says, per platform and per terminal, what has evidence and what does not.
"Receipt" means a recorded run kept in `qualification/receipts/` (a JSON summary and a transcript
of the bytes the app wrote and the terminal answered). "Evidence" is never inferred: a blank cell
means nobody has run it.

## Native packages

| Platform          | On npm | Tested                                            | Receipt                                                           |
| ----------------- | ------ | ------------------------------------------------- | ----------------------------------------------------------------- |
| `linux-x64-gnu`   | Yes    | Unit, PTY, Node 22 and Bun runtime suites in CI   | SSH route run on Debian 13, Node 22.22.1; Kitty under Xvfb in CI  |
| `darwin-arm64`    | Yes    | By hand on the maintainer's Mac                   | Kitty 0.49.2 and Ghostty 1.3.1, both pass (commit `f3b39079a07c`) |
| `darwin-x64`      | Yes    | No                                                | None                                                              |
| `linux-arm64-gnu` | Yes    | No                                                | None                                                              |
| Linux musl        | No     | No                                                | None                                                              |
| Windows           | No     | No (WSL2 is the intended route; it is not tested) | None for the addon (see the WezTerm row below)                    |

A platform with no row of evidence may work or may not.

## Terminals and routes

The route (Kitty graphics or cells) is chosen from what the terminal answers, never from its
name. This table lists the terminals someone has actually run.

| Terminal and host                             | Route          | Evidence                                                                                                                                     |
| --------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Kitty 0.49.2, macOS arm64                     | Kitty graphics | Receipt, pass: 3 uploads, no protocol violation, no leftover images, card pixels checked.                                                    |
| Ghostty 1.3.1, macOS arm64                    | Kitty graphics | Receipt, pass: same assertions as Kitty.                                                                                                     |
| Kitty, Linux x64 under Xvfb (CI)              | Kitty graphics | The `Linux qualification` workflow records a receipt on every `staging` run; it is a CI artifact and is not committed.                       |
| SSH session to Debian 13 (Node 22.22.1)       | Kitty graphics | Receipt: graphics route, no leftovers, cell fallback shows the cards, resize leaves no images.                                               |
| WezTerm 20240203 on Windows 11 (app on a Mac) | Cell           | Receipt, transcript only (no pixels): the app ran on the Mac over WezTerm's SSH client, so this proves the terminal side, not a Windows app. |
| WezTerm 20240203 through ConPTY               | Cell           | Receipt, transcript only: the terminal answers the graphics query, but the replies do not reach the app through ConPTY.                      |
| tmux, screen, Zellij                          | Cell           | No receipt. tmux can opt in to Kitty graphics (see [Getting started](getting-started.md#tmux)); screen and Zellij always use cells.          |
| Any other terminal                            | Cell           | No receipt. Its layout equals the Kitty route.                                                                                               |

See [Limitations](limitations.md) for what the cell route cannot draw and
[Environment variables](reference/environment.md) for the settings that force a route.
