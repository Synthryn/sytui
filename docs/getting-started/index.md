# Start here

SyTUI is currently a private incubation package. It is not available through a
normal registry install; use a checkout and the local packed workflow.

## Requirements

- Node.js `>=22 <25`
- npm
- A POSIX shell for the PTY smoke example

## First run

From the repository root, build the private package set:

```sh
npm run build
```

The public application boundary is deliberately small:

- `sytui` - lifecycle, source helpers, and public types
- `sytui/ui` - the application-facing component catalogue
- `@sytui/testing` - deterministic development and interaction tests

Use the minimal example on the [home page](../index.md), then read the
package-owned `packages/sytui/docs/quickstart.md` in the checkout for the
offline packed-consumer runbook and caller-owned lifecycle form.

## Before sharing an application

Run the packed-consumer check rather than relying on workspace links:

```sh
npm --prefix packages/sytui run pack:check
```

The package set remains `0.0.0`, private, and controlled-consumer only. Check
the [reference and support page](../reference/index.md) before treating any
runtime or terminal route as a release promise.
