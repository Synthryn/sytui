# SyTUI Mission

SyTUI makes terminal applications look, feel, and behave like modern web applications without Chromium, webviews, or browser engines.

SyTUI must enable developers to build applications using familiar React and Tailwind patterns with minimal terminal-specific knowledge.

## Documentation

The showcase is the documentation: a SyTUI app with a page, live demos, props,
keyboard map and accessibility notes for every component. From a checkout:

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm run showcase
```

Start with [the quickstart](packages/sytui/docs/quickstart.md), see
[docs/architecture.md](docs/architecture.md) for how SyTUI is built.

## Development

Node.js `>=22.22.1 <23`, pnpm 12 (pinned by `packageManager`; run
`corepack enable` once), and the Rust toolchain pinned in `rust-toolchain.toml`. Details, gates and performance budgets are in
[docs/development.md](docs/development.md).

```sh
pnpm install --frozen-lockfile
pnpm run build             # native addon and TypeScript packages
pnpm run check             # build, types, lint, format, tests, pack
pnpm run check:rust        # Rust format, check, clippy, tests, locked metadata
pnpm run check:perf        # performance budgets
pnpm run typecheck && pnpm run lint && pnpm run format:check
pnpm run check:dependencies
pnpm run knip
pnpm run test
pnpm run pack
pnpm run clean
```
