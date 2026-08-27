# @sytui/extension-sdk

Owns public extension manifests, capability requests, resource profiles, and
value-only declarative packages. Declarative packages contain bounded themes,
token sets, keymaps, recipes, icon sets, and scene templates. The loader checks
the existing SyTUI extension schema before applying artifact, contract,
platform, profile, capability, license, and resource policies.

Local package sources are accepted only when the caller explicitly enables
development mode. Loading is in-memory and does not grant terminal authority,
execute package code, or expose framework objects.

The legacy package boundary marker remains exported for compatibility:

```ts
export type PackageBoundary = never;
```

The extension API has its own major.minor line, independent of the core scene
contract. `SYTUI_EXTENSION_API_VERSION` is the host version and
`SYTUI_EXTENSION_API_RANGE` is the bounded same-family range shipped by this
SDK. Hosts should call `isValidExtensionApiRange` and
`satisfiesExtensionApi` before importing extension code; invalid or missing
declarations must be refused rather than guessed.

Declarative manifests carry a required `extensionApi` range in addition to the
core contract revision. A loader may pin its host version with
`extensionApiVersion`; otherwise it uses the SDK host version. Migration
decisions use the canonical decimal `stateSchemaRevision` integer, never the
display-oriented `artifactVersion`. Capability requests use closed, validated
scope values; only an exact `input` request becomes a grant, while required
unavailable capabilities and any terminal, process, or host authority are
refused with a remedy. Registry packages must also match a host-trusted
provenance digest or identity record; a package cannot establish trust with a
self-reported digest alone. Declarative resource profiles must keep terminal
operations, write boundaries, and persistent state at zero.

App-owned component slots are declared as closed value-only records with a
`componentId`, `slotId`, and JSON `defaultValue`. The SDK parses declarations
and optional JSON overrides, but does not register components or execute
factories. Hosts create a slot scope for each application instance.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
