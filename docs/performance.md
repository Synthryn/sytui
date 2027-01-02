# Performance

SyTUI keeps the work that grows with the screen in Rust: style, layout, damage tracking and output
encoding. State changes such as hover or focus restyle in the engine without running JavaScript.

## Budgets

`scripts/bench/budgets.json` holds the budgets the project checks with real terminal (PTY)
scenarios. Some of them:

| Scenario                                      | Budget          |
| --------------------------------------------- | --------------- |
| Key press in a 10,000-row list, p50 and p95   | 33 ms and 50 ms |
| Streaming append to 5,000 windowed lines, p95 | 16 ms frame     |
| Cold start of a counter app to first frame    | 300 ms          |
| CPU time of that start                        | 300 ms          |
| Key to screen beyond a bare echo, text cells  | 16 ms           |
| Key to screen beyond a bare echo, pictures    | 40 ms           |
| Idle CPU of a counter app                     | at most 1 %     |
| Peak memory of a counter app                  | at most 150 MB  |

These are limits for a warm, unloaded development machine, not guarantees for your terminal,
link or hardware. Over SSH, frames are paced for the slower link,
and animations pause while the terminal is behind with what it was sent. See
[slow links](guides/slow-links.md).

What is checked where:

- Counts (frames, operations, nodes, encoded bytes, renders, keys answered) do not depend on the
  machine's speed. `pnpm run check:counts` compares them with `scripts/bench/counts.json`; the
  medium check tier fails on a difference; `pnpm run check:counts --write` accepts new values.
- Key to screen ends when the whole answer stands on the terminal's screen. A raw-mode program that
  only echoes is measured in the same run and subtracted, so what is left is SyTUI's own share.
- That difference is judged on every machine; the medium check tier fails on it.
- Other times are judged only on the machine named in `budgets.json`, at a load average of at most 1.0.
- What an app keeps in memory (`node scripts/bench/memory/run.mjs`, Linux, heavy tier) is counted after
  a garbage collection, without free pages: at most 128 KiB for a mounted list row, and on a long tour
  through pages no more than 4 KiB of heap and 8 KiB of native memory per event.
- Memory is judged on the highest of five starts, idle CPU on the median, on every machine.

What the memory script found on Linux:

- No leak of native memory showed. On a tour of 14,000 events through showcase pages with pictures,
  what is in use stayed between 122 and 131 MB from event 1,400 to the end. The process holds about as
  much again in free pages that the allocator keeps for later, so its size says little about what the
  app needs.
- An app that shows only a spinner grows by about 20 MB in its first half minute and by up to 20 MB more
  in the second, then hardly at all. Under 4 MB of that is memory in use; the rest is free pages and V8's
  young generation, which the flag under [Keep your app fast](#keep-your-app-fast) caps.
  `node scripts/bench/memory/run.mjs --spinner-only` measures it.

## Hard limits

Too much content is an error while React renders it, so the nearest error boundary shows its fallback
and the rest of the app goes on. Without a boundary the app ends, and the message names the limit.
Removed content frees its share.

| For one app                            | At most | What reaches it                          |
| -------------------------------------- | ------- | ---------------------------------------- |
| Elements mounted at once               | 65,536  | a list of 70,000 rows of one `span` each |
| Text mounted at once                   | 4 MiB   | 5,000 rows of 1,000 bytes                |
| New content in one frame, encoded      | 16 MiB  | 28,000 text fields, mounted at once      |
| Work that has not reached the terminal | 96 MiB  | 40,000 elements with two `data-*` each   |
| Elements inside each other             | 256     | a component that nests itself            |

The text of an element with a `role` counts about three times, because assistive output repeats it.
The sizes are estimates on the safe side, so content can be refused a little before the limit. Each
error boundary keeps 1/64 of the limits free for its fallback and for the rest of the app.

The 96 MiB are a ceiling: nothing is reserved for it.

`Markdown` shows the beginning of a text that is too long and a line that says how many lines are
shown. It shows more once other content goes. Measured with nothing else in the app, it shows whole:

| Document                                                       | Lines, blank ones included |
| -------------------------------------------------------------- | -------------------------- |
| One-line paragraphs with a bold word and a code word           | 17,300                     |
| A reference guide with headings, lists, tables, links and code | 9,300                      |
| One list of short items                                        | 11,600                     |

When many `Markdown`s are too much together, the newest ones, the last in the document, are shown
whole. One above them shows its beginning, and every older one only the line "There is no room to
show this text." A text as short as that line is always shown. While the newest one streams, the
older ones give way to it in steps, and they come back when other content goes. All of them together
take at most 15/16 of what your other content leaves, so that the app around them can still change.
Each error boundary around that other content keeps its own 1/64 free: beside a page full of
`Markdown`, content inside one boundary can grow by about 3/64 of the limits, inside two by about
2/64, and inside four or more by next to nothing before the boundary shows its fallback.

Even that line is an element, and your own elements around each message count too, so a list that
grows without end still reaches the limit, and then fails like any other content. Use `VirtualFeed`
for a long chat or a transcript: every message can be read by scrolling to it, only what is near the
screen is mounted, and it costs less memory long before the limit.

## Keep your app fast

- Run released apps with `NODE_ENV=production`, so React uses its production build.
- Cap V8's young generation to use less memory: start the app's entry file with
  `#!/usr/bin/env -S node --max-semi-space-size=4`. `sytui dev` already passes the flag.
- Use `VirtualFeed` or a `Virtualizer` for long content instead of mounting every row.
- Precompile Tailwind to skip compiling at start: see
  [Starting without compiling Tailwind](guides/api.md#starting-without-compiling-tailwind).
- Find the slow frame with [profiling](guides/product-guide.md#profiling): `SYTUI_PROFILE=1`.

## Measure

From a checkout, after `pnpm run build`:

```sh
pnpm run check:counts      # counts, on any machine
pnpm run check:perf        # budgets
pnpm run bench:pty         # PTY latency scenarios
```

`node scripts/bench/check-instructions.mjs` (Linux, valgrind) counts the CPU instructions of each
engine frame, which barely move with machine load, and reports a change of more than half a percent.
The heavy tier fails on it. `--write` records figures for the architecture it ran on; the recorded ones
come from CI's `ubuntu-24.04`, so record new ones there when a change or a new toolchain moves them.
Without recorded figures for the machine's architecture it says that nothing was compared, and prints
what it measured.

Latency after an idle gap includes the machine's wake-up cost, so compare runs taken in the same
machine state.
