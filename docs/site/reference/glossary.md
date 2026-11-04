# Glossary

Short definitions for terms used across the site and package references. The
local reference pages remain the canonical discovery path for behavior and
limits.

| Term                   | Meaning                                                                                                                        | Read next                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| **Facade**             | The public `sytui` application boundary for lifecycle, sources, actions, themes, and public types                              | [`sytui` facade](facade.md)                                 |
| **React app**          | `createReactApp({ element })` owns one React root and its terminal app lifecycle; the caller owns process signals              | [Build your first app](../getting-started/first-app.md)     |
| **Catalogue**          | Terminal component contracts with React bindings in `@sytui/react` and native factories in `sytui/ui`                          | [Catalogue](ui.md)                                          |
| **Controller**         | A headless, caller-owned state machine with immutable snapshots and semantic actions                                           | [Controllers](controllers.md)                               |
| **NativeScreenSource** | A native screen a React root embeds with `NativeSource`; it supplies a snapshot and a render function, not an application host | [Facade reference](facade.md)                               |
| **Semantic command**   | A stable command ID shared by keyboard, pointer, programmatic actions, legends, and palettes                                   | [Navigation and overlays](../guides/navigation-overlays.md) |
| **Cell-first**         | Terminal output is measured and rendered in character cells; rich features keep a bounded text fallback                        | [Terminal model](../concepts/terminal-model.md)             |
| **Capability**         | Explicit route or host evidence for an optional feature; unknown is not enabled                                                | [Stability matrix](stability.md)                            |
| **Adapter**            | A typed, caller-owned handoff for auth, settings, tools, transactions, or extensions                                           | [Adapters](adapters.md)                                     |
| **Headless**           | A boundary that does not open a terminal, own terminal bytes, or require a PTY                                                 | [Controllers](controllers.md)                               |
| **Packed consumer**    | A clean consumer installed from local package archives, with no workspace-link assumption                                      | [Getting started](../getting-started/index.md)              |
| **PTY check**          | A physical pseudo-terminal integration check for lifecycle, route, and output behavior                                         | [Testing](testing.md)                                       |
| **Contract revision**  | Stable `major.minor` identity for a wire or schema contract, independent of package builds                                     | [Stability and release terms](stability.md)                 |
| **Incubation**         | Controlled private use while the `0.x` API can change                                                                          | [Stability and release terms](stability.md)                 |
| **Stable**             | A future authorized release status; no current package has it                                                                  | [Stability and release terms](stability.md)                 |
| **Unsupported**        | A route, platform, runtime, or package with no compatibility promise                                                           | [Stability and release terms](stability.md)                 |

## Related terms

- **Implementation package:** a workspace package that supports a public
  boundary but is not itself an application import contract.
- **Release candidate:** a complete aggregate checked by release validation;
  it is not the same as a published package.
- **Promotion:** an explicit release decision backed by fresh evidence; it is
  not implied by versioning or passing tests.
- **Fallback:** a bounded, documented alternative such as plain cell text or
  alt text when optional capability evidence is missing.

For the complete behavior and package boundaries, use the [facade reference](facade.md),
[catalogue reference](ui.md),
and [support matrix](stability.md).
