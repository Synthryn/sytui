# Glossary

Short definitions for terms used across the site and package references. The
linked package documents remain the canonical source for behavior and limits.

| Term                  | Meaning                                                                                                 | Read next                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Facade**            | The public `sytui` application boundary for lifecycle, sources, actions, themes, and public types       | [`sytui` facade](facade.md)                                                                                                           |
| **Catalogue**         | The `sytui/ui` set of application-facing terminal components                                            | [`sytui/ui` catalogue](ui.md)                                                                                                         |
| **Controller**        | A headless, caller-owned state machine with immutable snapshots and semantic actions                    | [Controllers](controllers.md)                                                                                                         |
| **AppSource**         | A source that supplies an element or state-driven render function to an app lifecycle                   | [Facade API guide](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/api.md#sources-and-state)                           |
| **Semantic command**  | A stable command ID shared by keyboard, pointer, programmatic actions, legends, and palettes            | [Facade API: keymaps](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/api.md#application-keymaps)                      |
| **Cell-first**        | Terminal output is measured and rendered in character cells; rich features keep a bounded text fallback | [Product guide: media](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md#media-and-capability-fallback) |
| **Capability**        | Explicit route or host evidence for an optional feature; unknown is not enabled                         | [Stability matrix](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/STABILITY.md#terminal-route-matrix)                      |
| **Adapter**           | A typed, caller-owned handoff for auth, settings, tools, transactions, or extensions                    | [Adapters](adapters.md)                                                                                                               |
| **Headless**          | A boundary that does not open a terminal, own terminal bytes, or require a PTY                          | [`@sytui/core` README](https://github.com/Synthryn/sytui/blob/dev/packages/sytui-core/README.md)                                      |
| **Packed consumer**   | A clean consumer installed from local package archives, with no workspace-link assumption               | [Quickstart](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/quickstart.md)                                            |
| **PTY check**         | A physical pseudo-terminal integration check for lifecycle, route, and output behavior                  | [Testing](testing.md)                                                                                                                 |
| **Contract revision** | Stable `major.minor` identity for a wire or schema contract, independent of package builds              | [Stability and release terms](stability.md)                                                                                           |
| **Incubation**        | Controlled private use while the `0.x` API can change                                                   | [Stability and release terms](stability.md)                                                                                           |
| **Stable**            | A future authorized release status; no current package has it                                           | [Stability and release terms](stability.md)                                                                                           |
| **Unsupported**       | A route, platform, runtime, or package with no compatibility promise                                    | [Stability and release terms](stability.md)                                                                                           |

## Related terms

- **Implementation package:** a workspace package that supports a public
  boundary but is not itself an application import contract.
- **Release candidate:** a complete aggregate checked by release validation;
  it is not the same as a published package.
- **Promotion:** an explicit release decision backed by fresh evidence; it is
  not implied by versioning or passing tests.
- **Fallback:** a bounded, documented alternative such as plain cell text or
  alt text when optional capability evidence is missing.

For the complete behavior and package boundaries, use the [public API guide](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/api.md),
[product guide](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md),
and [support matrix](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/STABILITY.md).
