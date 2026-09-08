# Stability and release terminology

This page is a reader-friendly index of the current support language. The
[canonical support and stability matrix](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/STABILITY.md)
is authoritative for package, runtime, terminal-route, and release claims.

## Current posture

| Term             | Current claim                                                        |
| ---------------- | -------------------------------------------------------------------- |
| Channel          | `incubation-alpha` only                                              |
| Package versions | `0.0.0`, with exact internal `0.0.0` pins                            |
| Publication      | Private; manifests are `private: true`; no public registry artifact  |
| Stable release   | None; no package is ready to be called stable                        |
| Node baseline    | `>=22 <25`; Node 22 is the required validation baseline              |
| Host Bun range   | `>=1.3 <2` where the host package's documented runtime proof applies |
| Core contract    | `sytui.core:0.10`; independent of package build versions             |

## Support words

| Label                      | Meaning                                                                              | What it does not mean                                                            |
| -------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| **Supported (incubation)** | Intended core path for controlled private consumers with a documented root contract  | Semver stability, public publication, or a production-wide compatibility promise |
| **Experimental**           | Useful for evaluation; lifecycle, compatibility, or performance is not release-ready | Production support                                                               |
| **Deferred**               | Outside the current integration path                                                 | Any support or compatibility promise                                             |
| **Stable**                 | A separately authorized, release-ready package line                                  | Current status: no package has this label                                        |
| **Private**                | Repository/package policy prevents public publication or install                     | A guarantee that every private implementation path is safe to import             |
| **Unsupported**            | No compatibility promise; the route/runtime/platform can be refused                  | Evidence that a local test or identity hint enables it                           |

## Package matrix (short form)

| Surface                                                                  | Current label                                            | Consumer guidance                                                                     |
| ------------------------------------------------------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `sytui`, `sytui/ui`, `@sytui/controllers`, `@sytui/testing`              | Supported (incubation)                                   | Use documented package roots for controlled consumers; testing stays development-only |
| `@sytui/core`, `@sytui/spec`, `@sytui/host-node`, `@sytui/extension-sdk` | Supported (incubation)                                   | Use the root contract for controlled integrations; ordinary apps prefer the facade    |
| `@sytui/jsx` and `@sytui/ui` implementation packages                     | Supported internally, not an application import contract | Use `sytui` and `sytui/ui` instead                                                    |
| `@sytui/extension-host`                                                  | Experimental                                             | Require the documented verified artifact, policy, and supported process boundary      |
| `@sytui/primitives`                                                      | Deferred                                                 | Conformance and renderer experiments only; use `sytui/ui` for application components  |

## Release words

| Term                      | Meaning                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Contract revision**     | Immutable `major.minor` identity such as `sytui.core:0.10`; migrations branch on this or on-disk schema integers, not package patches |
| **Package version**       | Build/release version; current private packages remain `0.0.0`                                                                        |
| **Channel**               | Release posture such as `incubation-alpha`; it is not a package version                                                               |
| **Promotion**             | A future, explicit decision to authorize beta or stable; it requires fresh metadata and evidence                                      |
| **Release candidate**     | A complete aggregate candidate validated by the release gate; it is not publication authorization                                     |
| **Packed consumer check** | Offline proof using package archives rather than workspace links or repository `dist`                                                 |
| **Known release gap**     | An explicitly documented missing matrix, evidence set, or policy needed before promotion                                              |

## Canonical detail

- [`STABILITY.md`](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/STABILITY.md)
  contains the full package, runtime, route, lifecycle, compatibility, release,
  and known-gap sections.
- [`release-metadata.json`](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/release-metadata.json)
  is the machine-readable release baseline.
- [Package metadata for `sytui`](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/package.json)
  shows the private flag, exports, files, engines, and exact internal pins.
