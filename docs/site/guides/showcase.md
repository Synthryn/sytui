# Run the showcase

The [showcase example](https://github.com/Synthryn/sytui/tree/dev/examples/sytui-showcase)
uses the SyTUI facade and UI catalogue. It runs from a source checkout, not as
an installable npm package.

You need Node.js `>=22.22.1 <23`, npm, and the repository's pinned Rust toolchain to
build the native runtime. From the repository root, install dependencies if
needed, build the packages, then run the example:

```sh
npm ci
npm run build
npm --prefix examples/sytui-showcase run run
```

Use `120x32` as the wide reference, then resize to `80x24`, `40x16`, and
`20x16`. The [showcase README's responsive visual acceptance](https://github.com/Synthryn/sytui/blob/dev/examples/sytui-showcase/README.md#responsive-visual-acceptance)
describes the title, palette, and content anchors checked by its tests. Those
tests compare terminal-cell output; they do not claim pixel output from a
particular emulator or a remote SSH session.
