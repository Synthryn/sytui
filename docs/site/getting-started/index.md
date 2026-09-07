# Start here

Use a checkout and the local packed workflow for a first run.

## Requirements

- Node.js `>=22 <25`
- npm
- A POSIX shell for the PTY smoke example

## First run

From the repository root, build the package set:

```sh
npm run build
```

Use the minimal example on the [home page](../index.md), then read the
package-owned `packages/sytui/docs/quickstart.md` in the checkout for the
offline packed-consumer runbook and caller-owned lifecycle form.

## Verify the local package

Run the packed-consumer check rather than relying on workspace links:

```sh
npm --prefix packages/sytui run pack:check
```

Check the [reference and support page](../reference/index.md) for the documented
support boundary before choosing a runtime or terminal route.
