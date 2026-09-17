# sytui-secure-publish

Private build helper used by `scripts/local-package-bundle.mjs`. It publishes
one already-validated bundle with retained directory descriptors and POSIX
`*at` operations. The helper is not a public SyTUI API and is never installed
globally or downloaded at runtime.

The bundle command runs this manifest directly with Cargo's locked dependency
graph; it never resolves a global executable or downloads a helper:

```sh
npm run bundle:local -- "$(mktemp -d)/sytui-packages"
```

Only macOS and Linux are supported. A failed publication leaves the staging
directory in place so the caller can inspect or remove it after the race or
filesystem condition is resolved.
