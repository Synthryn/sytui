# Start here

Build a small terminal app from the checkout, then grow it into a stateful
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

- Node.js `>=22 <25`
- npm
- A POSIX shell for the PTY smoke step in [Test behavior](testing.md)

## Install from this checkout

SyTUI is consumed from local package archives in this checkout. From the
repository root, build the package set and verify the packed facade first:

```sh
npm run build
npm --prefix packages/sytui run pack:check
```

To install the complete local closure in a new app, create the app directory
and pack each workspace package into a temporary directory:

```sh
set -eu
export SYTUI_ROOT="$(pwd)"
export APP_ROOT="$(mktemp -d)/hello-sytui"
export PACK_DIR="$(mktemp -d)"

node "$SYTUI_ROOT/packages/sytui/dist/cli.js" starter "$APP_ROOT"

for package in \
  sytui-spec sytui-core sytui-controllers sytui-extension-sdk \
  sytui-extension-host sytui-host-node sytui-jsx sytui-ui \
  sytui-testing sytui; do
  npm --prefix "$SYTUI_ROOT/packages/$package" run build --silent
  (cd "$SYTUI_ROOT/packages/$package" && npm pack \
    --ignore-scripts --pack-destination "$PACK_DIR" --silent)
done

npm --prefix "$APP_ROOT" install --offline --ignore-scripts \
  --no-audit --no-fund --package-lock=false --no-save \
  "$PACK_DIR"/sytui-*.tgz
npm --prefix "$APP_ROOT" run check
```

The starter command writes a strict project to a new empty directory. The
pages that follow show the public imports and the smallest changes needed when
you replace the generated screen with your own app.
