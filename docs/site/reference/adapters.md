# Adapters

Adapters are typed handoff points around application-owned resources. They
keep credentials, settings persistence, external tools, and extension policy
outside SyTUI. The public facade validates data and reports receipts; it does
not read secrets, invoke shells, open application paths, use the network, or
install process handlers for these bridges.

## Handoff map

| Need                             | Public entry point                                        | Ownership and status                                                                      |
| -------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Authentication state and actions | `createSytuiAuthAdapter`                                  | Caller owns credentials and action handling; supported incubation facade                  |
| Settings snapshots and forms     | `createSytuiSettingsSource`, `createSytuiSettingsForm`    | Caller owns codec, persistence, and submit behavior; supported incubation facade          |
| External editor handoff          | `createSytuiExternalEditorAdapter`                        | Caller supplies the callback; SyTUI never launches an editor; supported incubation facade |
| Commit and rollback receipts     | `runSytuiTransaction`                                     | Caller supplies commit and optional rollback callbacks; supported incubation facade       |
| Declarative extension packages   | `@sytui/extension-sdk`                                    | Value-only manifests and compatibility checks; supported incubation                       |
| Supervised component execution   | `@sytui/extension-host` via `createSytuiExtensionAdapter` | Host policy, verified artifact, and fail-closed process boundary required; experimental   |
| Node terminal boundary           | `@sytui/host-node`                                        | Low-level controlled host; ordinary applications should use `sytui`; supported incubation |

## Safety and compatibility rules

- Missing handlers, malformed snapshots, stale revisions, failed rollbacks, and
  unavailable capabilities are explicit failures, never success.
- Extension artifacts are exact verified bytes; manifests and capability
  ranges do not grant terminal or ambient process authority.
- Extension compatibility has its own API range. Core contract revisions and
  package build versions are different things.
- Unsupported platforms or unavailable process boundaries are refused before
  artifact evaluation. Do not infer a sandbox or production support claim
  from a unit test.

## Canonical documents

- [Facade reference](facade.md) is the public lifecycle and callback boundary.
- [Stability and release terminology](stability.md) defines support labels and
  compatibility claims.
- [Terminal model](../concepts/terminal-model.md) documents capability and
  restoration boundaries.

For app lifecycle ownership around an adapter, see the [facade reference](facade.md)
and [common workflows](../guides/common-workflows.md).
