# SyTUI

SyTUI makes terminal applications look, feel, and behave like modern web applications without Chromium, webviews, or browser engines. You write React components styled with Tailwind classes; a Rust engine renders them, preferring Kitty graphics and falling back to terminal cells with the same layout.

## Install

```sh
npm i react sytui
```

Alpha builds come from the private Forgejo registry; see `docs/getting-started.md`.

## Example

```tsx
import { run } from "sytui";

await run(<span className="font-bold text-primary">hello</span>).waitUntilExit();
```

`pnpm run showcase` runs the live component demo from a checkout.

## Documentation

Documentation lives in `docs/` in the repository and builds into a site with `pnpm run docs:build`.

## Development

Node.js `>=22.22.1 <23`, pnpm 12 (pinned by `packageManager`; run `corepack enable` once), and the Rust toolchain pinned in `rust-toolchain.toml`. Gates and performance budgets are in [docs/development.md](docs/development.md).

```sh
pnpm install --frozen-lockfile
pnpm run build   # native addon and TypeScript packages
pnpm run check   # build, types, lint, format, tests, pack
```
