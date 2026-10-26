# Stability and release terminology

This page is a reader-friendly index of the current support language. It is the
local reference for package, runtime, terminal-route, and release claims used
by the site.

## Current posture

| Term             | Current claim                                                          |
| ---------------- | ---------------------------------------------------------------------- |
| Channel          | `incubation-alpha` only                                                |
| Package versions | `0.0.0`, with exact internal `0.0.0` pins                              |
| Publication      | Private; manifests are `private: true`; no public registry artifact    |
| Stable release   | None; no package is ready to be called stable                          |
| Node baseline    | `>=22.22.1 <23`; Node `22.22.1` is the minimum and Unicode 17 baseline |
| Host Bun range   | `>=1.3 <2` where the host package's documented runtime proof applies   |
| Core contract    | `sytui.core:0.11`; independent of package build versions               |

The minimum is Node `22.22.1`: it embeds Unicode 17 data in `Intl.Segmenter`.
Node `22.22.0` reports Unicode 16 and does not satisfy the shared grapheme
contract. CI checks all 766 shared grapheme vectors at the minimum and at the
current Node 22 validation cell.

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
| **Contract revision**     | Immutable `major.minor` identity such as `sytui.core:0.11`; migrations branch on this or on-disk schema integers, not package patches |
| **Package version**       | Build/release version; current private packages remain `0.0.0`                                                                        |
| **Channel**               | Release posture such as `incubation-alpha`; it is not a package version                                                               |
| **Promotion**             | A future, explicit decision to authorize beta or stable; it requires fresh metadata and evidence                                      |
| **Release candidate**     | A complete aggregate candidate validated by the release gate; it is not publication authorization                                     |
| **Packed consumer check** | Offline proof using package archives rather than workspace links or repository `dist`                                                 |
| **Known release gap**     | An explicitly documented missing matrix, evidence set, or policy needed before promotion                                              |

## Platform and availability terms

Linux and macOS are active runtime support targets, not blanket qualification
claims. The required CI/release artifact is Linux x64 glibc. macOS qualification
remains necessary before Alpha completion, without requiring macOS CI runners.
Windows, ARM and musl remain in the implementation catalog with unverified
cells; WSL2 is the intended Windows development route, not integration evidence.

A catalog entry declares an implementation. Availability means that an archive
actually contains its artifact and attestation. Qualification names the exact
source, archive/native hashes, runtime and exercised behavior. Optional missing
cells do not fail release availability; every included cell remains subject to
provenance, checksum and reproducibility checks. Rendering always requires the
matching packaged native artifact.

## Canonical detail

The package manifests and release metadata are validated by the repository
release checks. Use this page for the stable reader-facing terminology rather
than a mutable branch URL.
