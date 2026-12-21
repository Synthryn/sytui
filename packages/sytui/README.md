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

Alpha builds come from the private Forgejo registry (`.npmrc` setup and supported
platforms are on the getting-started page). In `tsconfig.json`, set
`"jsx": "react-jsx"` and `"jsxImportSource": "@synthryn/sytui"`.

## Example

```tsx
import { run } from "@synthryn/sytui";

await run(<span className="font-bold text-primary">hello</span>).waitUntilExit();
```

## Documentation

Documentation lives in `docs/` in the repository and builds into a site with
`pnpm run docs:build`.
