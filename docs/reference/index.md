# Reference

## Public boundary

Application code enters through `sytui` and `sytui/ui`. Implementation package
subpaths are not a consumer contract. The package-owned
`packages/sytui/docs/api.md` in this checkout is the detailed API reference;
use it for lifecycle, source, interaction, themes, and component contracts.

## Support status

SyTUI is **private incubation alpha** and a controlled-consumer candidate. The
package set is version `0.0.0`, every package is private, and no package is
published to a registry or ready to be called stable. The exact support matrix
and release channel are maintained in `packages/sytui/STABILITY.md`.

## Runtime boundary

The [architecture guide](../architecture.md) records the shipped split between
TypeScript authoring and the native Rust cell runtime. Use that boundary when
deciding whether a feature belongs in application code, the public facade, or
the native execution path.
