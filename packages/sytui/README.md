# @synthryn/sytui

SyTUI builds web-style terminal applications from React 19 components styled
with Tailwind v4 classes. A Rust engine renders them, preferring Kitty graphics
and falling back to terminal cells with the same layout.

## Install

```sh
npm i @synthryn/sytui react
```

Alpha: APIs can change. Until the first npm release, build it from the repository (see the root
README). Native binaries target macOS and glibc Linux, arm64 and x64. In `tsconfig.json`, set
`"jsx": "react-jsx"` and `"jsxImportSource": "@synthryn/sytui"`.

## Example

```tsx
import { run } from "@synthryn/sytui";

await run(<span className="font-bold text-primary">hello</span>).waitUntilExit();
```

## Documentation

<https://synthryn.com/sytui/docs/>
