# SyTUI Mission

SyTUI makes terminal applications look, feel, and behave like modern web applications without Chromium, webviews, or browser engines.

SyTUI must enable developers to build applications using familiar React and Tailwind patterns with minimal terminal-specific knowledge.

## Documentation

The showcase is the documentation: a SyTUI app with a page, live demos, props,
keyboard map and accessibility notes for every component. From a checkout:

```sh
npm ci
npm run build
npm run showcase
```

Start with [the quickstart](packages/sytui/docs/quickstart.md), see
[docs/architecture.md](docs/architecture.md) for how SyTUI is built.

## Development

Node.js `>=22.22.1 <23`, npm 10, and the Rust toolchain pinned in
`rust-toolchain.toml`. Details, gates and performance budgets are in
[docs/development.md](docs/development.md).

```sh
npm ci
npm run build             # native addon and TypeScript packages
npm run check             # build, types, lint, format, tests, pack
npm run check:rust        # Rust format, check, clippy, tests, locked metadata
npm run check:perf        # performance budgets
npm run typecheck && npm run lint && npm run format:check
npm run check:dependencies
npm run knip
npm run test
npm run pack
npm run clean
```
