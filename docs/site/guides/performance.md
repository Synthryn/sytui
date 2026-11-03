# Performance and frame budget

SyTUI targets smooth typing and streaming: a frame, from accepted mutation batch to
terminal bytes, should fit in 16 ms. This page records how that is measured, what
the numbers were on a realistic workload, and which costs remain.

## Measure it

```sh
node scripts/bench/run.mjs --frames 200 --out bench.json            # engine frames + Kitty wire replay
node scripts/bench/run.mjs --frames 200 --compare bench-before.json  # per-scenario before/after rows
cargo bench -p sytui-engine --features perf-spans --bench frame_bench -- --only stream --stats
```

Each sample is one frame: apply the mutation batch, solve layout, commit the cell
(or pixel-geometry) frame. The `perf-spans` feature adds per-stage timers
(`sytui_engine::perf_spans`: layout, paint build, graphics plan, cell backend, diff,
ANSI); without it the spans compile to nothing. Numbers are the median and p95 over
the measured frames after 20 warm-up frames, release profile, one thread.

| Scenario                 | Workload                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `stream`                 | 150 markdown-shaped messages (3,142 nodes) in a following scroll view; one `SetText` per 16 ms tick, a new line every 15 ticks |
| `typing-while-streaming` | The same stream plus a composer keystroke in every third frame (only keystroke frames are recorded)                            |
| `dashboard-*`            | 48 bordered, gradient, shadowed cards: idle, border recolor ("hover"), live metrics, scrolling                                 |
| `resize-storm`           | The transcript at a new size every frame (60–200 columns, 20–60 rows)                                                          |

`cell` is the cell route; `kitty` derives the graphics plan from a pixel witness.
The `kitty-wire` rows replay the same workloads through the native graphics bridge
and report the bytes that would be written to the terminal.

## Reference numbers

Apple M1 Pro, 120×40 viewport, release build, 200 frames:

| Scenario (cell route)     | Median before → after    | p95 before → after        | ANSI bytes p95 before → after |
| ------------------------- | ------------------------ | ------------------------- | ----------------------------- |
| stream                    | 36.0 → 10.0 ms           | 64.1 → 18.8 ms            | 64,906 → 18,398               |
| typing while streaming    | 36.5 → 10.7 ms           | 65.4 → 37.4 ms            | 181 → 53                      |
| dashboard hover / metrics | 4.7 / 4.6 → 4.0 / 4.2 ms | 4.8 / 10.2 → 4.2 / 5.4 ms | 3,413 / 378 → 3,133 / 315     |
| resize storm              | 46.6 → 36.9 ms           | 56.0 → 39.1 ms            | 69,331 → 9,095                |

## What keeps frames cheap

- **Fallback index.** Cell-fallback containers are collected once per frame; per-node
  queries are set lookups, and trees without fallbacks skip the ancestor walk.
- **Intrinsic cache sizing.** The cache holds four entries per node slot. A tree is
  measured under about 2.7 constraint variants per solve, so a smaller cache evicts
  exactly what the next solve needs.
- **Text measurement.** Printable ASCII is sized by length. Other text is segmented
  once and remembered by exact content in a bounded per-thread memo.
- **Shared nodes.** Engine clones share retained nodes copy-on-write
  (`EngineState::node_mut` un-shares only the node a mutation touches), so the
  transactional candidate copy that every commit makes stays cheap.
- **ANSI output.** After a single-width ASCII patch the encoder skips the next cursor
  move, and the next style sequence when it is identical. Wide and non-ASCII text,
  tail clears, cursor placement and removals always reposition, so terminal width
  disagreement cannot drift the cursor.

## Known costs

- Layout still maps, validates and fingerprints every node on each solve (about
  1.5 µs per node), so frame time grows with tree size. The engine admits at most
  4,096 nodes; virtualize long lists.
- A scroll-offset change re-places every node under the scroll view, because
  placements are absolute. A following transcript pays this when a new line opens
  (about 18 ms at 3,142 nodes).
- A resize re-solves the whole tree under new constraints (about 30 ms at 3,142 nodes).
- Whole-screen scrolls are repainted cell by cell; the encoder does not use terminal
  scroll regions.
- The cell backend lowers the full paint list for any change, so a dashboard repaint
  costs about 2 ms even when one cell changed.
