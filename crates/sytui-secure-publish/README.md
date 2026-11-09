# sytui-secure-publish

Private build helper used by `scripts/release/local-package-bundle.mjs`. It publishes
one already-validated bundle with retained directory descriptors and POSIX
`*at` operations. The helper is not a public SyTUI API and is never installed
globally or downloaded at runtime.

The bundle command runs this manifest directly with Cargo's locked dependency
graph; it never resolves a global executable or downloads a helper:

```sh
npm run bundle:local -- "$(mktemp -d)/sytui-packages"
```

Only macOS and Linux are supported. The final destination is committed
atomically; the original staging directory is intentionally retained and the
command reports its path for explicit caller cleanup.
