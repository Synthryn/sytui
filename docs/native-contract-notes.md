# Native contract notes

Rules for the style, protocol and session layers that a change must keep.

## Wire and catalogue compatibility

- Catalogue revisions append properties; they never renumber existing ones. Historical manifests stay
  byte-identical.
- Canonical opacity is in thousandths (0.5 is 500). The retained host `opacity` key stays byte alpha.
- Text emphasis is a set, emitted in `bold dim inverse italic underline` order. Array order from
  TypeScript is not preserved.
- Unsupported wire values are refused, never dropped silently: the emphasis set has no `overline` or
  `line-through`. The class compiler is separate: it draws `line-through` as strikethrough.
- ANSI16 and ANSI256 colours keep their palette identity until the renderer projects them.
- An explicit `none` differs from removing a declaration.
- Wire admission does not replace the lifetime accounting of retained and render memory.
- `SetStyleAuthoring` nodes cannot also take direct `SetStyle`, `RemoveStyle` or `SetStyleClasses`
  operations. Theme removal is refused while source owners remain.

## Memory accounting

Rich style values and their owners (queued, presented, executing, cached and computed) are charged to
the session's 64 MiB resident-work limit until they are destroyed, including the overlap while a value
is cloned. Reserve before allocating and release after dropping. A refused quota fails the frame; it
never falls back to cells. This limit is not a process memory limit, and pixel and output budgets are
separate.

The retained-map bound assumes the B-tree layout of the pinned toolchain. Check it when upgrading
Rust or adding removals to projection.

## Regenerating artifacts

```sh
node scripts/build/cargo-dev.mjs test -p sytui-engine-style --lib regenerate_catalog_artifacts -- --ignored
node scripts/build/cargo-dev.mjs test -p sytui-engine-style --lib regenerate_registry_artifacts -- --ignored
node scripts/spec/generate-native-authoring-data.mjs --write
pnpm --filter=@synthryn/sytui run style-source:update   # after a versioned manifest change
```

The `*:check` commands, run by `pnpm run check`, verify that generated files are current.
