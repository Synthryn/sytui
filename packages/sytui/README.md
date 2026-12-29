# @synthryn/sytui

SyTUI builds web-style terminal applications from React 19.3+ components styled
with Tailwind v4 classes. A Rust engine renders them, preferring Kitty graphics
and falling back to terminal cells with the same layout.

## Install

```sh
npm i @synthryn/sytui react
```

Alpha: APIs can change between releases. Requires Node.js 22.22.1+ (22.x), 24.15+ (24.x) or 26,
and React 19.3 or newer. Native packages cover macOS and Linux with glibc (arm64 and x64), Linux
with musl such as Alpine (x64), and Windows (x64). In `tsconfig.json`, set `"jsx": "react-jsx"` and
`"jsxImportSource": "@synthryn/sytui"`.

## Example

```tsx
import { run } from "@synthryn/sytui";

await run(<span className="font-bold text-primary">hello</span>).waitUntilExit();
```

## Command line

```sh
npx sytui starter ./my-terminal-app   # generate a starter app in an empty directory
npx sytui dev src/main.tsx            # run an app and reload it on changes
npx sytui test                        # bundle and run *.test.ts(x) files
```

`sytui dev` needs `esbuild` in your project for `.ts`, `.tsx` and `.jsx` entries, or `react-refresh` and
`oxc-transform`, which also keep component state across saves. `sytui test` needs `esbuild`.

## Documentation

<https://synthryn.com/sytui/docs/>
