# @synthryn/sytui

SyTUI builds web-style terminal applications from React 19 components styled
with Tailwind v4 classes. A Rust engine renders them, preferring Kitty graphics
and falling back to terminal cells with the same layout.

## Install

```sh
npm i @synthryn/sytui react
pnpm add @synthryn/sytui react
yarn add @synthryn/sytui react
bun add @synthryn/sytui react
```

Prebuilt binaries: macOS (arm64, x64) and glibc Linux (x64, arm64). In
`tsconfig.json`, set
`"jsx": "react-jsx"` and `"jsxImportSource": "@synthryn/sytui"`.

## Example

```tsx
import { run } from "@synthryn/sytui";

await run(<span className="font-bold text-primary">hello</span>).waitUntilExit();
```

## Documentation

Documentation lives in `docs/` in the repository and builds into a site with
`pnpm run docs:build`.
