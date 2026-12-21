# Performance

SyTUI keeps the work that grows with the screen in Rust: style, layout, damage tracking and output
encoding. State changes such as hover or focus restyle in the engine without running JavaScript.

## Budgets

`scripts/bench/budgets.json` holds the budgets the project checks with real terminal (PTY)
scenarios. Some of them:

| Scenario                                     | Budget          |
| -------------------------------------------- | --------------- |
| Key press in a 10,000-row list, p50 and p95  | 33 ms and 50 ms |
| Streaming append to 5,000 mounted lines, p95 | 16 ms frame     |
| Cold start of a counter app to first frame   | 300 ms          |
| Idle CPU of a counter app                    | at most 1 %     |
| Peak memory of a counter app                 | at most 150 MB  |

These are limits for a warm, unloaded development machine, not guarantees for your terminal,
link or hardware. Over SSH, frames are paced for the slower link.

## Keep your app fast

- Run released apps with `NODE_ENV=production`, so React uses its production build.
- Use `VirtualFeed` or a `Virtualizer` for long content instead of mounting every row.
- Precompile Tailwind to skip compiling at start: see
  [Starting without compiling Tailwind](guides/api.md#starting-without-compiling-tailwind).
- Find the slow frame with [profiling](guides/product-guide.md#profiling): `SYTUI_PROFILE=1`.

## Measure

From a checkout, after `pnpm run build`:

```sh
pnpm run check:perf        # budgets; add --warm to keep the CPU awake
pnpm run bench:pty         # PTY latency scenarios
```

Latency after an idle gap includes the machine's wake-up cost, so compare runs taken in the same
machine state.
