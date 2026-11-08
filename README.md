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

| Package                 | Role                                                                            |
| ----------------------- | ------------------------------------------------------------------------------- |
| `sytui`                 | Public convenience facade and `sytui/ui` entry points                           |
| `@sytui/spec`           | Versioned framework-neutral semantic contracts                                  |
| `@sytui/core`           | Headless semantic host, lifecycle, recovery, and themes                         |
| `@sytui/host-node`      | Node process adapter, native loader, and physical output boundary               |
| `@sytui/jsx`            | Native JSX runtime and semantic authoring model                                 |
| `@sytui/controllers`    | Keyboard, pointer, focus, and interaction controllers                           |
| `@sytui/ui`             | Application-facing terminal components and widgets                              |
| `@sytui/react`          | Supported React 19 strict-TSX facade ([README](packages/sytui-react/README.md)) |
| `@sytui/testing`        | Deterministic headless testing and conformance helpers                          |
| `@sytui/extension-sdk`  | Versioned extension contract                                                    |
| `@sytui/extension-host` | Supervised extension host for controlled integrations                           |

`@sytui/react` is part of the exact-pinned private
package closure and targets the existing native semantic host, not React DOM.
The `sytui` facade remains the native application entry point. Applications should
not depend on private native renderer or terminal-host internals unless they
are building a controlled integration. Native crate ownership is listed in the
[architecture guide](docs/architecture.md#ownership-map).

## Requirements

- Node.js `>=22.22.1 <23` (Node 22 only) and npm 10, both selected from the
  supported toolchain on `PATH`
- A POSIX shell for the PTY smoke example
- Rust 1.85.0 and Cargo to build the native runtime from source and to run
  contributor checks. Every application renders through the native host, so a
  matching `@sytui/host-node` native artifact is always required; consumers of
  prebuilt packages do not need a Rust toolchain

## Quick start

Install the workspace dependencies and run the root TypeScript/workspace gate:

```sh
command -v node
node --version
command -v npm
npm --version
npm ci
npm run check
```

Verify the commands report Node.js 22.22.1 or newer within Node 22 and npm 10.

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

Set these compiler options in the application's `tsconfig.json`:

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "@sytui/react"
  }
}
```

A minimal TSX surface looks like this:

```tsx
import { run } from "sytui";
import { Text } from "@sytui/react";

await run(<Text text="hello" />).waitUntilExit();
```

`run` returns a handle with `exit()`, `waitUntilExit()` and `rerender(element)`;
components leave through `useApp().exit()` from `@sytui/react`. See
`packages/sytui/docs/quickstart.md` and the package README for the stateful form.

### Authoring model

- **One entry point.** `run(<App />)` owns the single React root and the process
  boundary (signals, fatal-failure cleanup, terminal restoration); there is no
  separate root, source or action-registry wiring.
- **Hooks.** From `@sytui/react`: `useApp().exit()` leaves the app,
  `useClipboard().write(text)` writes through the terminal (OSC 52, wrapped for
  tmux), `useCapabilities()` reads live, route-scoped terminal evidence, and
  `useAction(commandId, handler)` binds a command to the component that owns it.
- **Kit components.** `@sytui/react` ships composed chrome built from catalogue
  primitives: `GlyphIcon`, `Chip`, `NavItem`/`NavList`, `SearchField`,
  `ActionBar`, `Steps`, `StatusLine`, `Kbd`, `Stepper`, `SwatchGroup`, `RadioCard`
  and `Toggle`. Each takes `className`, `style` and a typed `partStyles` keyed by
  its parts, and exports a `…Variants` function with its default utilities. See
  [Kit components](docs/site/reference/kit.md).
- **Kitty first, cells always.** Rich paint (rounded corners, gradients, shadows,
  translucency, vector icons) renders through the Kitty graphics protocol when the
  native session proves support on the current terminal route. Without proof, or
  inside `tmux`, `zellij`, `screen` or Mosh, the same layout renders through the
  cell backend with documented degradation, never a blank region. Set
  `SYTUI_RENDERER=cell` to force cells. See the
  [terminal model](docs/site/concepts/terminal-model.md#graphics-renderer).
- **SSH.** Probing and graphics work over SSH; delayed bytes are quarantined by
  route generation. `@sytui/host-node` admits caller-authenticated SSH channels
  into isolated sessions (`createSshSessionServer`). See the
  [SSH route](docs/site/support/terminal-routes.md#ssh-route) and
  [lifecycle](docs/site/concepts/lifecycle.md).

## Local React SDK bundle

All release packages remain private `0.0.0` on the `incubation-alpha` channel.
After `npm run build` has produced the verified native artifact, create a new
directory outside this checkout:

```sh
npm run bundle:local -- /tmp/sytui-sdk-bundle
```

The bundle's `manifest.json` records every package archive and SHA-256 digest,
including `@sytui/react`. Install the complete closure in the consumer, not a
workspace link. React requires `react >=19.3.0 <20` and exactly
`react-reconciler 0.34.0`; strict TSX also needs `@types/react@19.3.0`.
Prefetch these and their transitive dependencies into a local npm cache before
disconnecting, then run from the consumer:

```sh
npm install --offline --ignore-scripts --no-audit --no-fund \
  --cache /path/to/prefetched-npm-cache \
  /tmp/sytui-sdk-bundle/packages/*.tgz \
  react@19.3.0 @types/react@19.3.0
```

Set `strict: true`, `jsx: "react-jsx"`, and `jsxImportSource: "@sytui/react"`
in `tsconfig.json`. The runtime fails closed with
`SYTUI_REACT_INCOMPATIBLE_VERSION` for an unsupported React/reconciler pair:
install `react@19.3.0` and `react-reconciler@0.34.0`, remove incompatible
overrides, and reinstall `@sytui/react`.

`npm run pack:check --workspace=@sytui/react` proves a cold, offline tarball-only
installation with an empty cache and unreachable registry. It prints archive
contents, hashes, resolved peers, and the strict TSX/native-consumer commands.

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

These are common root commands; see the
[contributor command map](CONTRIBUTING.md#find-the-right-root-command) for
focused validation and tooling routes.

| Command                    | Purpose                                                           |
| -------------------------- | ----------------------------------------------------------------- |
| `npm run build`            | Build workspace packages in dependency order                      |
| `npm run build:typescript` | Build the TypeScript package closure without native work          |
| `npm run showcase`         | Build and open the component showcase (after one `npm run build`) |
| `npm run showcase:fresh`   | Build every package, then open the showcase                       |
| `npm run test`             | Run root and workspace tests                                      |
| `npm run typecheck`        | Typecheck the strict workspace project                            |
| `npm run lint`             | Run type-aware Oxlint with warnings denied                        |
| `npm run format`           | Format tracked source and configuration                           |
| `npm run format:check`     | Verify formatting without changing files                          |
| `npm run check`            | Run the complete build, static, test, and package gate            |
| `npm run clean`            | Remove generated build output                                     |
| `npm run pack`             | Run package/export checks                                         |
| `npm run test:release`     | Test the reusable release gate                                    |
| `npm run release:check`    | Validate an existing aggregate release candidate                  |
| `npm run publish:dry-run`  | Run the gate without publishing; npm registry is offline          |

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

Before a release, provide an aggregate containing the required
`linux-x64-gnu` artifact under `packages/sytui-host-node/dist/native` and run
`npm run release:check`. The eight-cell catalog is not an availability promise.
The gate does not rebuild or replace the candidate: it verifies every included
artifact, authenticated provenance, checksums, notices, and clean reproducibility,
then runs the TypeScript, Rust, test, format, and pack gates. Optional catalog cells
are checked when included; missing optional artifacts do not fail the release gate.
Linux and macOS are active runtime support targets, but neither is release-qualified
by catalog membership or Linux-only CI. Qualification records must name the exact
source, native artifact and installed package cohort. The Rust gate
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

Applications are authored as one React root: use `jsx: "react-jsx"` and
`jsxImportSource: "@sytui/react"` and follow the
[React SDK guide](packages/sytui-react/README.md) for peers and renderer roots.
It needs no DOM or browser; the Rust-owned native host renders the root.

## License

SyTUI is distributed under MIT terms; see [LICENSE](LICENSE) and
[THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES).
