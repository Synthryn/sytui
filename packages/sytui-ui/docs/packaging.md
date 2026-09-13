# @sytui/ui packaging

Use the package root when an application needs every UI component, controller
adapter, and the complete catalogue:

```ts
import { AppShell, createActionRegistry } from "@sytui/ui";
```

Use a selective entrypoint when the application only needs one stable slice:

```ts
import { Button, Stack, Text } from "@sytui/ui/primitives";
import { DataGrid, createDataGridSource } from "@sytui/ui/collections";
import { CATALOGUE, getCatalogueContract } from "@sytui/ui/catalogue";
```

The selective entries are ESM package exports and are safe for normal bundler
tree shaking. `primitives` avoids catalogue metadata; `collections` avoids the
complete catalogue and unrelated surfaces; `catalogue` includes its deferred
component registrations so manifest examples remain executable. Do not import
`src`, `dist`, or individual implementation files: those paths are outside the
consumer contract and are intentionally not exported.

For a local checkout, build the workspace before packing. `npm pack --ignore-scripts`
includes the declared `dist` output, package metadata, README, legal notices,
and this guide. A packed consumer should import the same root or selective
subpath specifiers; do not rewrite them to filesystem paths.
