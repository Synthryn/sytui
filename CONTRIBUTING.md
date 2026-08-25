# Contributing

SyTUI changes should be focused, type-safe, and covered by deterministic tests.

## Set up a checkout

Use Node.js 22 through 24 and npm:

```sh
npm ci
npm run check
```

During iteration, run the narrowest package or example check that exercises
the change, then run `npm run check` before opening a change for review.

## What to change

- Keep public behavior in the package that owns its contract.
- Keep the facade independent from private terminal-host implementation details.
- Declare package dependencies in the package that imports them.
- Keep adapter-specific code inside its adapter package.
- Add deterministic tests for changed behavior.
- Do not require credentials, network access, or generated user state in tests.
- Keep scripts reusable and tied to a package command or CI check.
- Preserve the separate MIT grants and inherited attribution in `LICENSE` and
  `THIRD-PARTY-NOTICES`.

Use the package-local scripts for focused validation:

```sh
npm --workspace=@sytui/core run test
npm --workspace=sytui run pack:check
npm --workspace=@sytui/ui run typecheck
```

The complete gate is the final authority:

```sh
npm run check
```

## Examples and adapters

Examples are independent consumers. When changing a public entry point, run at
least one packed-consumer check and one representative example. React, Vue, and
Solid adapters have separate peer dependencies and should be changed only when
the adapter contract is part of the change.
