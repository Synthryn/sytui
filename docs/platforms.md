# Platforms

SyTUI ships eight native addon packages (`native/<platform>/`), but only one platform is built
and tested by CI. This page says, per platform and per terminal, what has evidence and what does
not. "Receipt" means a recorded run kept in `qualification/receipts/` (a JSON summary and a
transcript of the bytes the app wrote and the terminal answered). "Evidence" is never inferred:
a blank cell means nobody has run it.

## Native packages

CI is Forgejo on one Linux x64 homelab runner. There is no macOS or Windows CI yet (owner
decision: more runners later). The GitHub copy of the repository has no workflows at all.

| Platform (`native/...`) | Built                                             | Tested                                               | Receipt                                                           | Notes                                                                                           |
| ----------------------- | ------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `linux-x64-gnu`         | Yes, every `staging` run (native artifact job)    | Yes: unit, PTY, Node 22 and Bun runtime suites in CI | SSH route run on Debian 13, Node 22.22.1; Kitty under Xvfb in CI  | The only addon the registry carries; consumers here need no Rust compiler.                      |
| `linux-x64-musl`        | No                                                | No                                                   | None                                                              | Manifest only.                                                                                  |
| `linux-arm64-gnu`       | No                                                | No                                                   | None                                                              | Manifest only.                                                                                  |
| `linux-arm64-musl`      | No                                                | No                                                   | None                                                              | Manifest only.                                                                                  |
| `darwin-arm64`          | By hand, from a checkout, on the maintainer's Mac | By hand; no CI                                       | Kitty 0.49.2 and Ghostty 1.3.1, both pass (commit `f3b39079a07c`) | Build from a checkout with the pinned Rust toolchain; the registry has no macOS addon.          |
| `darwin-x64`            | No                                                | No                                                   | None                                                              | Manifest only.                                                                                  |
| `win32-x64`             | No                                                | No                                                   | None for the addon (see the WezTerm row below)                    | The app has not run on Windows; WezTerm on Windows was only the terminal for an app on a Mac.   |
| `win32-arm64`           | No                                                | No                                                   | None                                                              | Manifest only. WSL2 is the intended Windows development route, not a Windows integration claim. |

"Built" for a platform that CI does not build means someone ran `pnpm run build` there; nothing
keeps it working. A platform with no row of evidence may work or may not.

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
