# `sytui` facade

The `sytui` package is the preferred application boundary. It connects a TSX
`AppSource` to the native host; application code owns state, components, and
actions while the runtime owns terminal rendering and lifecycle details.

## Quick scan

| Surface                                                                    | What it covers                                                                           | Status                      |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------- |
| `sytui`                                                                    | `createApp`, `runApp`, sources, actions, themes, input, render options, and public types | Supported (incubation)      |
| `sytui/ui`                                                                 | Standard component catalogue; see the [catalogue index](ui.md)                           | Supported (incubation)      |
| `sytui/starter`                                                            | Deterministic starter generator for a new empty directory                                | Private incubation aid      |
| `sytui/jsx-runtime` and `sytui/jsx-dev-runtime`                            | JSX compiler targets selected by TypeScript                                              | Public compiler entries     |
| `@sytui/host-node`, `@sytui/jsx`, `@sytui/ui`, and implementation subpaths | Lower-level host or implementation packages                                              | Not an application contract |

## Lifecycle choice

| Choose                              | Ownership                                                    | Typical use                      |
| ----------------------------------- | ------------------------------------------------------------ | -------------------------------- |
| `runApp({ source, ...options })`    | SyTUI runs the app and installs its default interrupt policy | A top-level terminal application |
| `createApp({ source, ...options })` | The caller explicitly runs, steps, and closes the app        | An embedding application or test |

Both return the documented app contract. `close()` and `dispose()` are
idempotent; use one terminal lifecycle owner and close it in `finally`.

## Public groups

| Group                       | Start with                                                  | Canonical detail                                                                                                                                                                                                               |
| --------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| App lifecycle and sources   | `createApp`, `runApp`, `staticSource`, `createAppSource`    | [API: lifecycle](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/api.md#application-lifecycle) and [sources](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/api.md#sources-and-state)           |
| Keymaps and interaction     | `compileKeymap`, `defineKeymap`, `app.interaction`          | [API: keymaps](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/api.md#application-keymaps)                                                                                                                      |
| Themes and terminal styling | `defineTheme`, `createThemeProvider`, `cx`                  | [API: themes](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/api.md#themes) and [className utilities](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/api.md#tailwind-like-classname-utilities) |
| Caller-owned integrations   | Auth, settings, extension, editor, and transaction adapters | [Adapter contracts](adapters.md)                                                                                                                                                                                               |

## Canonical documents

- [`sytui` API guide](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/api.md)
  is the detailed function and option reference.
- [`sytui` quickstart](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/quickstart.md)
  is the offline packed-consumer runbook.
- [`sytui` product guide](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md)
  contains component recipes, limits, accessibility, diagnostics, and media.
- [`sytui` migration guide](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/migration-guide.md)
  maps an existing terminal application to the public boundary.
- [`sytui` README](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/README.md)
  is the package overview and starter reference.
