# SyTUI

SyTUI is a TypeScript and TSX framework for terminal user interfaces. The
extracted baseline provides a semantic, framework-neutral core; a Node terminal
host; JSX authoring; reusable UI components; deterministic testing; and
experimental framework adapters.

The current repository is an extracted TypeScript baseline. Workspace packages
are kept together so their contracts, tests, and packed-consumer checks can be
validated as one unit.

## Package map

| Package                 | Role                                                                       |
| ----------------------- | -------------------------------------------------------------------------- |
| `sytui`                 | Public convenience facade and `sytui/ui` entry points                      |
| `@sytui/spec`           | Versioned framework-neutral semantic contracts                             |
| `@sytui/core`           | Headless semantic host, lifecycle, recovery, themes, and rendering helpers |
| `@sytui/host-node`      | Node terminal lifecycle, input parsing, capabilities, and output boundary  |
| `@sytui/jsx`            | Native JSX runtime and semantic authoring model                            |
| `@sytui/controllers`    | Keyboard, pointer, focus, and interaction controllers                      |
| `@sytui/primitives`     | Lower-level responsive layout primitives                                   |
| `@sytui/ui`             | Application-facing terminal components and widgets                         |
| `@sytui/testing`        | Deterministic headless testing and conformance helpers                     |
| `@sytui/extension-sdk`  | Versioned extension contract                                               |
| `@sytui/extension-host` | Supervised extension host for controlled integrations                      |
| `@sytui/react`          | Experimental React renderer adapter                                        |
| `@sytui/vue`            | Experimental Vue renderer adapter                                          |
| `@sytui/solid`          | Experimental Solid renderer adapter                                        |

The `sytui` facade is the preferred application entry point. Applications
should not depend on private renderer or terminal-host internals unless they
are building a controlled integration.

## Requirements

- Node.js 22 through 24
- npm
- A POSIX shell for the PTY smoke example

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
- `examples/sytui-agent-console` covers a packed consumer for agent-console
  terminal surfaces.
- `examples/sytui-pty-smoke` runs the public facade through a real POSIX PTY.

Build a package or run an example from its directory when iterating on one
surface. The package-local `build`, `test`, `lint`, `format:check`, and
`pack:check` scripts are the narrowest useful checks.

## Development

The root scripts are intentionally small:

| Command                | Purpose                                                |
| ---------------------- | ------------------------------------------------------ |
| `npm run build`        | Build workspace packages in dependency order           |
| `npm run test`         | Run root and workspace tests                           |
| `npm run typecheck`    | Typecheck the strict workspace project                 |
| `npm run lint`         | Run type-aware Oxlint with warnings denied             |
| `npm run format`       | Format tracked source and configuration                |
| `npm run format:check` | Verify formatting without changing files               |
| `npm run check`        | Run the complete build, static, test, and package gate |
| `npm run clean`        | Remove generated build output                          |
| `npm run pack`         | Run package/export checks                              |
| `npm run bench`        | Run the retained representative harness, when present  |

Keep tests deterministic: do not require credentials, network access, a real
clock, or a user repository. PTY checks are explicit integration checks and
are not a substitute for the headless suite.

## Framework adapters

The React, Vue, and Solid packages are preserved as experimental adapters. They
are isolated from the framework-neutral packages and are not required to use
the `sytui` facade. Adapter behavior and framework-specific peer dependencies
are tested in their own package lanes.

## License

SyTUI is distributed under MIT terms. The extracted baseline includes inherited
Pi attribution and SyTUI's separate MIT grant; see [LICENSE](LICENSE) and
[THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES).
