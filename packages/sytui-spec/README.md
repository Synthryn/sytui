# @sytui/spec

Owns the versioned, framework-neutral SyTUI contract. Schemas, canonical values,
revision rules, and conformance vectors belong here. It must stay offline,
native-free, terminal-free, framework-free, and independent of the consuming
application.

The package exports exact `major.minor` revision identities, immutable manifest
verification against a trusted revision ledger, canonical identity-record
digests, independent compatibility axes, and typed negotiation outcomes.
Unknown critical features refuse with a stable code and remedy; unavailable
optional features remain explicit. Stale capability observations become typed
unknown evidence tied to their route generation.

The `sytui.core:0.15` boundary has seven closed JSON Schema 2020-12 documents
and explicit entrypoints for scene, semantic, cell, terminal, capability,
accessibility, extension, scenario, trace, and benchmark records. Every object
schema denies additional properties. Abstract 64-bit values use bounded
canonical decimal strings.

`canonicalizeContractJson` rejects duplicate keys and malformed Unicode while
parsing. `canonicalizeContractValue` rejects non-JSON values, cycles, unsafe
numeric projections, schema violations, graph cycles, and invalid references.
Both validate the complete candidate before producing RFC 8785 bytes or a
SHA-256 hash. `admitCanonicalContractValue`, also exported from the package
root, shares `canonicalizeContractValue`'s value validation and
canonicalization, but adds the validated JSON `value` to its successful result
alongside `schemaId`, `canonicalJson`, and `sha256`. Rejected candidates are
never mutated.

The structural schema catalog and canonical vectors are immutable artifacts
under `spec/sytui`. Revision `0.15` (accessibility `0.8`) extends the closed semantic role
vocabulary with menuitemcheckbox, menuitemradio, alertdialog and navigation, and the optional
semantic state with activeDescendant, current, level, modal, multiselectable, orientation,
posInSet, setSize and sort. Revision `0.13` added slider, spinbutton, group, radiogroup, tooltip,
meter, searchbox and gridcell. Immutable history is retained through `0.14`, with bounded
canonical `Uint64` values.
This package does not infer a contract revision from a package version,
adapter, profile, or observed terminal capability.

The native mutation/event slice is a separately revisioned contract. Its
checked-in manifest is verified with `verifyNativeSliceManifest`, which rejects
unknown fields, protocol or vector drift, digest tampering, and untrusted
revision content before callers use its limits or wire tags.

The Rust-owned semantic role/state policy is checked in as
`spec/sytui/semantic-contract.json`. `semantic:check` verifies its generated
TypeScript, Python, and Go projections; the accessibility snapshot schema stays
the wire-level source for role, name, state, relationships, and disclosure
fields. These projections describe framework metadata only and do not claim an
OS screen-reader, UIAutomation, AT-SPI, or AccessKit bridge.

The portable component metadata is checked in as
`spec/sytui/component-catalogue.json`. `catalogue:check` verifies its immutable
major.minor revision, canonical hash, and generated TypeScript and Rust
projections; executable component implementations remain owned by `@sytui/ui`.

`crates/sytui-protocol` remains the executable authority for the native slice's
wire values. `spec/sytui/native-slice-manifest.json` records its accepted wire
identity: revisions, magic values, operation/event tags, limits, vectors, and
fuzz seeds. The generated JSON and TypeScript projections are checked mirrors.
Run
`npm run protocol:check --workspace=@sytui/spec` to verify the generated
language-neutral metadata and TypeScript declarations, then execute the Rust
manifest check; the command must stay clean without exposing Rust memory layout
as an ABI. `npm run wire:update --workspace=@sytui/spec` refreshes those
generated projections after an accepted manifest change.

## Public entrypoint

Consumers import the framework-neutral contract from `@sytui/spec`:

```ts
import { getContractSchemaDocument, SYTUI_CORE_REVISION } from "@sytui/spec";

const sceneSchema = getContractSchemaDocument("SceneSnapshot");
console.log(SYTUI_CORE_REVISION, sceneSchema.$schema);
```

The package is currently private while the public engine is stabilized, but
its packed surface is already self-contained. Build it, create a temporary consumer, and
install the generated tarball without a registry or network dependency:

```sh
npm --prefix packages/sytui-spec run build
tmpdir=$(mktemp -d)
tarball=$(cd packages/sytui-spec && npm_config_cache="$tmpdir/cache" npm pack --json --pack-destination "$tmpdir" \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s)[0].filename))')
npm_config_cache="$tmpdir/cache" npm install --offline --ignore-scripts --no-audit --no-fund \
  --prefix "$tmpdir/consumer" "$tmpdir/$tarball"
(cd "$tmpdir/consumer" && node --input-type=module -e \
  'import { SYTUI_CORE_REVISION } from "@sytui/spec"; console.log(SYTUI_CORE_REVISION)')
rm -rf "$tmpdir"
```

The package test runs the same packed-consumer proof with an isolated npm
cache. It verifies that the exported revision and schema document resolve from
the tarball rather than the source tree.

`npm run pack:check` runs the same proof for this package's clean consumer and
also checks that its archive contains compiled `dist` files without source
paths.
