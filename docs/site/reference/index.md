# Reference

Use this section as a map, not a second API manual. Each page names the
supported entry point, the job it covers, and the canonical package document
for details.

## Find a contract

| I need to...                                           | Start here                                                  | Canonical detail                                                    |
| ------------------------------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------- |
| Start, run, or embed an app                            | [`sytui` facade](facade.md)                                 | [Lifecycle and ownership](../concepts/lifecycle.md)                 |
| Choose a terminal component                            | [`sytui/ui` catalogue](ui.md)                               | [Local component recipes](../guides/index.md)                       |
| Compose navigation, search, status and stepper chrome  | [Kit components](kit.md)                                    | [Component customization](../concepts/component-customization.md)   |
| Add retained keyboard, pointer, or editor state        | [Controllers](controllers.md)                               | [Forms and editor](../guides/forms-editor.md)                       |
| Write deterministic component or native tests          | [Testing](testing.md)                                       | [Testing guide](../guides/testing.md)                               |
| Keep auth, settings, tools, or extensions caller-owned | [Adapters](adapters.md)                                     | [Adapter ownership rules](adapters.md)                              |
| Check a term or release claim                          | [Glossary](glossary.md) and [stability](stability.md)       | [Local support matrix](stability.md)                                |
| Decide whether a Tailwind or CSS value can migrate     | [Tailwind and CSS compatibility](tailwind-compatibility.md) | [Tailwind/CSS migration guide](../guides/tailwind-css-migration.md) |

## Import boundary

| Label           | Meaning                                                              | Use                                                                                      |
| --------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Public**      | Documented application import                                        | `sytui`, `@sytui/react`, `sytui/ui`, `sytui/starter`, and documented JSX runtime entries |
| **Controlled**  | Root package intended for private integration or tests               | `@sytui/controllers`, `@sytui/testing`, and explicitly documented adapter boundaries     |
| **Private**     | Workspace package or implementation path, even when it has an export | Do not import it from ordinary application code                                          |
| **Unsupported** | No compatibility promise; a route or runtime may be refused          | Do not infer support from a green local test                                             |

SyTUI is currently **private incubation alpha**. No package is stable or
published to a public registry. See [stability and release terminology](stability.md)
for the status vocabulary and the current package matrix.

## Related guides

- [Start here](../getting-started/index.md) for the packed local workflow.
- [Build](../guides/index.md) for task-oriented recipes.
- [Tailwind and CSS migration](../guides/tailwind-css-migration.md) for a bounded styling migration.
- [Common workflows](../guides/common-workflows.md) for an existing terminal
  application.
