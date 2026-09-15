# SyTUI

SyTUI is a TypeScript and TSX framework for terminal user interfaces. The
workspace provides a semantic, framework-neutral core; first-party TSX
authoring; reusable UI components; a native Rust execution path; and
deterministic testing.

The TypeScript authoring and control plane is kept beside the native Rust
workspace so their contracts, tests, and packed-consumer checks can be
validated as one unit. See the [architecture guide](docs/architecture.md) for
the ownership boundary and contributor workflow.

## Package map

| Package                 | Role                                                              |
| ----------------------- | ----------------------------------------------------------------- |
| `sytui`                 | Public convenience facade and `sytui/ui` entry points             |
| `@sytui/spec`           | Versioned framework-neutral semantic contracts                    |
| `@sytui/core`           | Headless semantic host, lifecycle, recovery, and themes           |
| `@sytui/host-node`      | Node process adapter, native loader, and physical output boundary |
| `@sytui/jsx`            | Native JSX runtime and semantic authoring model                   |
| `@sytui/controllers`    | Keyboard, pointer, focus, and interaction controllers             |
| `@sytui/primitives`     | Lower-level responsive layout primitives                          |
| `@sytui/ui`             | Application-facing terminal components and widgets                |
| `@sytui/testing`        | Deterministic headless testing and conformance helpers            |
| `@sytui/extension-sdk`  | Versioned extension contract                                      |
| `@sytui/extension-host` | Supervised extension host for controlled integrations             |

The `sytui` facade is the preferred application entry point. Applications
should not depend on private native renderer or terminal-host internals unless
they are building a controlled integration. Native crate ownership is listed in
the [architecture guide](docs/architecture.md#ownership-map).

## Requirements

- Node.js 22 through 24
- npm
- A POSIX shell for the PTY smoke example
- Rust 1.85.0 and Cargo for native workspace checks and builds (optional for
  TypeScript-only applications)

## Quick start

Install the workspace dependencies and run the full local gate:

```sh
npm ci
npm run check
```

Build, test, typecheck, lint, format, and package checks are also available
individually:

```sh
npm run build
npm run test
npm run typecheck
npm run lint
npm run format:check
npm run pack
```

A minimal TSX surface looks like this:

```tsx
/** @jsxImportSource sytui */

import { runApp, staticSource } from "sytui";
import { Text } from "sytui/ui";

await runApp({ source: staticSource(<Text>hello</Text>) });
```

For a caller-owned lifecycle, use `createApp` and close it in a `finally`
block. See `packages/sytui/docs/quickstart.md` and the package README for the
stateful form.

## Examples

The examples are independent consumers and verification targets rather than
additional runtime packages:

- `examples/sytui-showcase` presents the public component catalogue.
- `examples/sytui-agent-console` covers a packed external consumer for
  agent-stream and approval terminal surfaces.
- `examples/sytui-pty-smoke` runs the public facade through a real POSIX PTY.

Build a package or run an example from its directory when iterating on one
surface. The package-local `build`, `test`, `lint`, `format:check`, and
`pack:check` scripts are the narrowest useful checks.

## Development

The root scripts are intentionally small:

| Command                    | Purpose                                                  |
| -------------------------- | -------------------------------------------------------- |
| `npm run build`            | Build workspace packages in dependency order             |
| `npm run build:typescript` | Build the TypeScript package closure without native work |
| `npm run test`             | Run root and workspace tests                             |
| `npm run typecheck`        | Typecheck the strict workspace project                   |
| `npm run lint`             | Run type-aware Oxlint with warnings denied               |
| `npm run format`           | Format tracked source and configuration                  |
| `npm run format:check`     | Verify formatting without changing files                 |
| `npm run check`            | Run the complete build, static, test, and package gate   |
| `npm run clean`            | Remove generated build output                            |
| `npm run pack`             | Run package/export checks                                |
| `npm run test:release`     | Test the reusable release gate                           |
| `npm run release:check`    | Validate an existing aggregate release candidate         |
| `npm run publish:dry-run`  | Run the gate without publishing; npm registry is offline |
| `npm run bench`            | Run the retained representative harness, when present    |

Native Rust development uses the pinned toolchain in `rust-toolchain.toml`.
Cargo resolves dependencies from its configured registry as needed, while
`Cargo.lock` and `--locked` keep each check on the reviewed dependency set; no
dependency source tree is required in this checkout. Run the native workspace
gate with:

```sh
npm run check:rust
```

The native gate includes formatting, strict workspace checking, Clippy, tests,
and locked Cargo metadata validation.

Before a release, provide a complete aggregate under
`packages/sytui-host-node/dist/native` and run `npm run release:check`. The
gate does not rebuild or replace that candidate: it verifies every canonical
native cell, aggregate provenance, checksums, notices, and reproducibility,
then runs the TypeScript, Rust, test, format, and pack gates. The Rust gate
always resolves dependencies online from crates.io using `Cargo.lock` and
`--locked`; no vendored source tree or Cargo source replacement is used.
`npm run publish:dry-run` runs the same read-only gate without publishing and
uses an unreachable npm registry for its package checks.

The release gate records the candidate Git revision before validating package,
release, and TypeScript inputs and requires a clean source worktree before and
after every child gate. It compares every tracked worktree blob with the
candidate revision, including tracked files under build output directories;
declared output directories are exempt only for untracked or ignored outputs.
Repository-local Git credential helpers and authorization extraheaders are
rejected before child gates, and child Git configuration clears generic helper
and extraheader values.

The release gate isolates HOME, Cargo, npm, and Git configuration while
preserving proxy and certificate settings needed to reach crates.io. It
validates the pinned Rust toolchain and its recorded provenance before running
child gates. The pin authenticates the exact `minimal` host component set
(`cargo`, `rustc`, host `rust-std`, `rustfmt`, and `clippy`) by file content;
cross-compilation `rust-std` archives are pinned separately against the host
that executes Cargo and rustc. Additional, missing, or changed components fail
closed. Release checks support Linux and macOS; Windows fails closed until its
MSVC and SDK environment can be validated.
The [architecture guide](docs/architecture.md) describes the source owners,
native event wake/drain handoff, real-worktree contribution flow, and the
release-bound validation command.

Keep tests deterministic: do not require credentials, network access, a real
clock, or a user repository. PTY checks are explicit integration checks and
are not a substitute for the headless suite.

## Authoring model

SyTUI supports first-party TSX through the `sytui` facade and its JSX runtime.
It does not require an external UI framework, a DOM, or framework-specific peer
dependencies. Use `/** @jsxImportSource sytui */` (or configure
`jsxImportSource: "sytui"`) and import components from `sytui/ui`.

## License

SyTUI is distributed under MIT terms; see [LICENSE](LICENSE) and
[THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES).
