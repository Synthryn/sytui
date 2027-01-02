# Slow links

How to set up a remote host, send fewer bytes, and what SyTUI does when the link stalls.

## Set up the host once

A host that does not know your terminal's `TERM` name gives cells fewer colours than the pictures
beside them. Install the terminfo entry, or make sure `COLORTERM=truecolor` reaches the host.

From Kitty, this does both:

```sh
kitten ssh myserver
```

To copy the entry by hand, once per host:

```sh
infocmp -a xterm-kitty | ssh myserver tic -x -o \~/.terminfo /dev/stdin
infocmp -x xterm-ghostty | ssh myserver -- tic -x -
```

To forward `COLORTERM` instead, both ends must agree. Without the server's line, sshd drops the
variable.

```text
# ~/.ssh/config on your machine
SendEnv COLORTERM

# /etc/ssh/sshd_config on the server
AcceptEnv COLORTERM
```

Setting `TERM=xterm-256color` alone is not a fix: it limits cells to 256 colours.

## Send fewer bytes

From the smallest change in looks to the largest:

| Setting               | Effect                                                                   |
| --------------------- | ------------------------------------------------------------------------ |
| `ssh -C myserver`     | Compresses the stream. The app looks the same.                           |
| `SYTUI_TEXT=terminal` | Keeps pictures for shapes and images; text uses the terminal's own font. |
| `SYTUI_RENDERER=cell` | Sends no pictures. The whole app is drawn with terminal cells.           |

Set the variables on the host, where the app runs:

```sh
SYTUI_TEXT=terminal node app.js
```

## What SyTUI does on its own

- **Animation pace.** Over SSH and Mosh, animation frames are at least 50 ms apart. An animation
  also skips frames while the terminal's oldest open answer is more than 200 ms later than its
  quickest one. Key presses and other updates are never held back for this. A terminal that never
  answers keeps the 50 ms pace.
- **Large changes.** A dialog over a large window can need more pictures than one frame should carry.
  The page stays as it is while they are sent in small parts, and the dialog appears once they are
  sent. Until then clicks go to the page you see, and keys to what has the focus: you can type into
  a palette that is about to appear, but Enter and Space press nothing in a dialog that is not there
  yet. Only what is pressed while the last bytes are still on a slow link can reach a dialog just
  before you see it. The page stands still for a second at most: after that the dialog appears with
  cells in place of the missing pictures. Photos are not waited for: the rest of the page appears
  first. What moves on the page, as when you scroll, does not wait either, and cells stand in there
  too. In a split footer and in tmux every change shows that way.
- **Pictures without an answer.** After 5 seconds without an answer, SyTUI sends no new pictures and
  leaves the ones on the screen. If the silence goes on for 30 seconds, plus one second for each
  megabyte not yet answered, the app goes on in cells.
- **A link that stops.** The app pauses and does not end; see `SYTUI_WRITE_RETRY_MS` in
  [environment variables](../reference/environment.md) to end it with an error instead. SSH and the
  system can take in about a megabyte before the app notices, so old frames may play back first when
  the link returns.
- **Mosh.** Mosh drops picture sequences, so the app always uses cells there.

[Performance](../performance.md) lists the budgets and how to measure them.
