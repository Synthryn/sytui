# Start here

This onboarding path is for a source checkout, not an npm registry install.
SyTUI packages are private and are not published to npm; a separate app needs
local packages built from a checkout.

Build a React 19 terminal app with `createReactApp`, then grow it into a stateful
dashboard. Follow the pages in order:

1. [Build your first app](first-app.md)
2. [Add state and actions](stateful-dashboard.md)
3. [Handle resize, input, and close](input-and-lifecycle.md)
4. [Style the screen](styling.md)
5. [Test behavior](testing.md)

Before choosing a runtime or terminal route, check the [stability and release
terminology](../reference/stability.md). That page owns the current incubator,
runtime, and support details.

## Requirements

- Node.js `>=22.22.1 <23`
- npm
- A POSIX shell for the PTY smoke step in [Test behavior](testing.md)

## Install from the alpha registry

Alpha builds are published to the private Forgejo npm registry of the
`Synthryn` organisation. Every package is published at one lockstep version
with exact internal pins. The native addon ships for Linux x64 glibc; the
macOS arm64 addon is not yet part of the registry tarballs, so use a source
checkout on macOS (below). Create a Forgejo access token with `read:package`
and add the registry to the consumer project's `.npmrc`:

```ini
@sytui:registry=https://git.jarodschupp.com/api/packages/Synthryn/npm/
//git.jarodschupp.com/api/packages/Synthryn/npm/:_authToken=${FORGEJO_NPM_TOKEN}
```

Forgejo serves the unscoped `sytui` facade from the same registry, so name it
explicitly the first time (the `@sytui/*` scope line above resolves the rest of
the closure):

```sh
export FORGEJO_NPM_TOKEN=...   # never commit it
npm i sytui --registry=https://git.jarodschupp.com/api/packages/Synthryn/npm/
```

Alpha versions use the `alpha` dist-tag. The `Alpha registry packages` Forgejo
workflow packs, verifies and publishes them: `v*` tags and staging dispatches
with `SYTUI_PUBLISH_APPROVED=true` publish, every other run is
`npm publish --dry-run`.

## Install from this checkout

SyTUI is consumed from local package archives in this checkout. Install the
workspace dependencies once, then run the checkout bootstrap from the
repository root:

```sh
npm ci
npm run bootstrap -- ./hello-sytui
```

The command builds the checkout, verifies the packed facade, creates the
starter application, packs the local runtime closure into a temporary
directory, and installs those archives with npm's offline mode. It then runs
the generated app's `check` script against the packed consumer. No registry is
contacted, package install scripts are not run, and no package lock is written.
Pass another empty directory when you want a different destination:

```sh
npm run bootstrap -- ./my-terminal-app
```

The bootstrap requires Node.js `>=22.22.1 <23`, npm, and an installed checkout
(`npm ci`). It refuses to overwrite a non-empty destination and reports the
failed prerequisite or command when setup cannot continue. The starter command
writes a strict project to the new directory. The pages that follow show the
public imports and the smallest changes needed when you replace the generated
screen with your own app.

## Package a docs-only scratch app

When you only need the package archives for an isolated docs example, build the
checkout and materialize the public closure into a caller-owned directory:

```sh
BUNDLE_DIR="$(mktemp -d)/sytui-packages"
npm run build
npm run bundle:local -- "$BUNDLE_DIR"
```

The bundle contains the version-consistent public packages and the current
verified native artifact. It is created offline, checked with a temporary Node
22 consumer, and does not write archives or generated output into the checkout.
The command uses only the locked repository-source `sytui-secure-publish` helper
and reports the retained staging path for explicit cleanup. If the helper or
verified native artifact is unavailable, it fails closed with a remedy instead
of bypassing native provenance or release checks.
