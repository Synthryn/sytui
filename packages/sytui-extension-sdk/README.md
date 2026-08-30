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
provenance identity record; a package cannot establish trust with a
self-reported digest alone. Declarative resource profiles must keep terminal
operations, write boundaries, and persistent state at zero.

App-owned component slots are declared as closed value-only records with a
`componentId`, `slotId`, and JSON `defaultValue`. The SDK parses declarations
and optional JSON overrides, but does not register components or execute
factories. Hosts create a slot scope for each application instance.

## Canonical declarative package recipe

The following is the smallest complete package a packed consumer can build and
load. Keep the resource digest in the manifest tied to the exact `resources`
value; changing either requires publishing a new artifact digest.

```ts
import { SYTUI_CORE_REVISION } from "@sytui/spec";
import {
  computeDeclarativePackageDigest,
  loadDeclarativePackage,
  SYTUI_EXTENSION_API_VERSION,
  type DeclarativeManifest,
  type DeclarativePackageResources,
} from "@sytui/extension-sdk";

const resources: DeclarativePackageResources = {
  themes: [],
  tokenSets: [],
  keymaps: [],
  recipes: [],
  iconSets: [],
  sceneTemplates: [],
};
const manifest: DeclarativeManifest = {
  manifestRevision: "0.1",
  packageId: "example.declarative",
  artifactVersion: "1.0.0",
  artifactDigest: computeDeclarativePackageDigest(resources),
  contractId: "sytui.core",
  contractRevision: SYTUI_CORE_REVISION,
  semanticHash: "181dd5aee83d75b6c36b63d25e9ac338220f7262b02f6d31e8b591826e2fed26",
  extensionApi: ">=0.4 <0.5",
  contributionId: "example.theme",
  displayName: "Example theme",
  extensionClass: "declarative",
  capabilityRequests: [],
  resourceProfile: {
    profileId: "default:0.1",
    revision: "0.1",
    memoryBytes: 1,
    stackBytes: 1,
    executionMicros: 1,
    hostCallMicros: 1,
    messageBytes: 1,
    sceneNodes: 1,
    sceneDepth: 1,
    pendingTasks: 0,
    eventsPerSecond: 1,
    outputBytes: 1,
    terminalOperations: 0,
    writeBoundaries: 0,
    persistentStateBytes: 0,
    restartsPerMinute: 0,
  },
  stateSchemaRevision: "0",
  platforms: ["universal"],
  licenseExpression: "MIT",
  publisher: { name: "Example", source: "https://example.test/sytui" },
  provenanceDigest: null,
};

const loaded = loadDeclarativePackage(
  { manifest, source: { kind: "bundled" }, resources },
  {
    platform: "darwin",
    profile: "default:0.1",
    expectedSource: { kind: "bundled" },
    extensionApiVersion: SYTUI_EXTENSION_API_VERSION,
    supportedContractRange: SYTUI_CORE_REVISION,
  },
);
if (!loaded.ok) throw new Error(loaded.error.code);
```

Use `contractRange` instead of `supportedContractRange` when the host owns a
different naming convention, but provide exactly one explicit range. Do not
omit it or infer it from the package, and do not provide both names at once.
`expectedSource` is host-owned acquisition identity; the package's `source`
field is metadata and cannot select a trust path. A registry source additionally
requires the manifest's `provenanceDigest` and a host-owned
`expectedProvenance` identity record with matching `packageId`, `reference`,
`artifactDigest`, and `provenanceDigest`; an `expectedProvenanceDigest` is only
a cross-check when that complete record is also supplied, and a self-reported
digest is not trust.

Capability requests use the closed scopes `global`, `hover`, `input`, and
`output`. The loader grants only exact host capability IDs requested at
`input` scope, and never grants terminal, process, or host authority. Invalid
package fields return typed errors whose `received` value is a redaction-safe
JSON Pointer such as `/manifest/capabilityRequests/0/scope`.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
