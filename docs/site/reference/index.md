# Reference

## Public boundary

Application code enters through `sytui` and `sytui/ui`. Implementation package
subpaths are not a consumer contract. The package-owned
`packages/sytui/docs/api.md` in this checkout is the detailed API reference;
use it for lifecycle, source, interaction, themes, and component contracts.

## Support status

SyTUI is **private incubation alpha**. The package set is on the
`incubation-alpha` channel at version `0.0.0`, with `private: true`,
`private-only` publication, and `not-authorized` release status. It is not
published to a public registry, and no package is ready to be called stable.
The exact support matrix is maintained in `packages/sytui/STABILITY.md`.

## Runtime boundary

The shipped split is TypeScript authoring over a native Rust cell runtime. Keep
application state and components at the public facade; keep terminal rendering,
Unicode-safe text, cells, and lifecycle in the native execution path.
