# sytui

SyTUI builds web-style terminal applications from React 19 components styled
with Tailwind v4 classes. A Rust engine renders them, preferring Kitty graphics
and falling back to terminal cells with the same layout.

## Install

```sh
npm i react sytui
pnpm add react sytui
yarn add react sytui
bun add react sytui
```

Alpha builds come from the private Forgejo registry; the
[getting started](./docs/quickstart.md) page covers the `.npmrc` setup and the
supported platforms. In `tsconfig.json`, set `"jsx": "react-jsx"` and
`"jsxImportSource": "sytui"`.

## Example

```tsx
import { run } from "sytui";

await run(<span className="font-bold text-primary">hello</span>).waitUntilExit();
```

## Documentation

- [Getting started](./docs/quickstart.md): install, a first app, tests.
- [Product guide](./docs/product-guide.md): components, forms, overlays, diagnostics and profiling.
- [API guide](./docs/api.md): lifecycle, Tailwind styling, themes, configuration, testing, starter generator.
- [Migration guide](./docs/migration-guide.md): moving an existing terminal UI, runtime and artifact support.
- [Stability and handoff matrix](./STABILITY.md)

The full site builds from a checkout with `pnpm run docs:build`.
