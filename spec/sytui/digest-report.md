# SyTUI 0.11 digest report

Contract: `sytui.core:0.11`

Hash algorithm: SHA-256 over UTF-8 bytes. All recorded digests are lowercase
64-character hexadecimal values.

## Revision decision

The immutable `sytui.core:0.10` manifest remains archived and its ledger mapping
is unchanged. Extending the events contract with Kitty keyboard modifier fields
changes the checked cross-frontend contract boundary, so the current contract
is a new `0.11` minor revision. The accessibility contract remains `0.4`.

The transition is auditable as:

- from: `sytui.core:0.10` manifest digest
  `6d96460cf3d999def037c9830a843b5bec93a5f5c3d0eb963ccc08f07aea0767`;
- to: `sytui.core:0.11` manifest digest
  `465ed3d9077c40e4af5e7af336927b901b75d8b873ad7f9ca4b7528f43245287`;
- reason: Kitty keyboard modifier fields extend the immutable 0.10 event
  contract while accessibility remains at 0.4.

## Reproduction rules

- `manifestDigest` hashes the manifest's canonical JSON projection after the
  `manifestDigest` field is removed. It therefore binds the schema, revision
  vectors, and every fixture digest below.
- Each schema digest hashes the RFC 8785 canonical JSON bytes of the complete
  checked-in schema document.
- Semantic digests retain the accepted RFC 8785 identity-record hashes because
  the listed behavioral invariants are versioned explicitly.
- `vectorSetDigest` hashes the exact UTF-8 bytes of `revision-vectors.json`,
  including its final newline.
- `artifactDigests.canonicalValues` hashes the canonical RFC 8785 projection
  of `canonical-values.json`; embedded manifest digest fields are replaced by
  zero digests to avoid a self-reference.
- `artifactDigests.compatibilityMatrix` and `artifactDigests.invalidFixtures`
  hash the exact UTF-8 bytes of their files, including the final newline.
- `closed-schema-report.json` records each schema digest, its exact entrypoints,
  the current manifest digest, and the revision decision.
- `revision-ledger.json` retains the historical `0.1` through immutable `0.10`
  mappings and adds the current `0.11` mapping. Verification refuses earlier
  revisions before consulting the current entry.

## Recorded digests

Manifest digest:
`465ed3d9077c40e4af5e7af336927b901b75d8b873ad7f9ca4b7528f43245287`

Vector-set digest:
`a406cf97f5eb7d213e6efb53f58b645354c5fe2cba08b1e2d5cc3cfa316fdb4e`

Fixture digests:

- canonical values: `60b57cea37d3275fb60bc555703f45ad4e558f9825e25352e3823906e2533068`;
- compatibility matrix: `1c2e36bd2f8029364585fd05a7a5dd3034d68064874b2df2753c60b4c60f8192`;
- invalid fixtures: `409c8888542c22b217a5c0ced0367ab493300f5094fc4ce65b65834e3f74eac0`.

Schema-catalog digest:
`3cd51e7c9b06dab4e1e348b037d6b76e867f60742f05f8087b85e10292b587b4`

| Contract              | Revision | Semantic SHA-256                                                   | Schema SHA-256                                                     |
| --------------------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `sytui.core`          | `0.11`   | `66bbaee1d3d53901d2b1651806008b1629e7d6c4a4c931dc828946f3f7bf96e9` | `4e1ad57fcbeb8de015b032599ae223ec85201d8a80e00c197abb2b099f3ced1f` |
| `events`              | `0.5`    | `dbf109ab8e2f172e1a6506026b7bd69d18e2f3535fdcef00db1ac9445d215eac` | `83ac6f4058d3056019138bf8903a3d15b86e931057db8e05c990f0a4b7aecaf5` |
| `CellFrame`           | `0.2`    | `5521f70614c0d4da6eef2b01abcca03c32a4090adbeefa6726b106c9615755e0` | `0df6ec6a446c50625b497caa248bb77b7bb23a8ec745b2006ece3de50ff47ee2` |
| `TerminalTransaction` | `0.2`    | `cb3dd8ac28ceed09af2335db3aaf829b674b0e82d62e17554c5d3bcb41d0a2d3` | `ad5b403e1c384052cd336c26c74c24ed7db9141596d5e6592228995379557aae` |
| `accessibility`       | `0.4`    | `b7e0f4be58eff6caded7bb3c5adf82232114ef2656cac64faf8558f32d7b79a4` | `484dd660cbecdaba5fc8f9e0fb4111819e08a28eccca3a6321d0c10d76ad3bc4` |
| `scenarios`           | `0.2`    | `b718ca0cbb5278a92242918ab56e6870ebced64184760a6be317bce11a69f876` | `70cd294e4a09fedc2cd350b33794adab1e2d2c42d86d35c1d8d69f293ceda94f` |
| `traces`              | `0.2`    | `7f756393c3997294db9eec5e63392bf29ed89306e84bc529fbe2c93c144f5226` | `b139a5f77aafa92933d9957a42623e5b797ee5e43b9b8d1d2b5a93c03643679a` |

## Compatibility result

The current manifest negotiates exact `0.11` contract identity. The immutable
`0.10`, `0.9`, `0.8`, `0.7`, `0.6`, `0.5`, `0.4`, `0.3`, `0.2`, and historical `0.1` manifests
remain audit evidence and are refused as unsupported inputs. Package SemVer,
adapters, features, profiles, and observed route-generation capabilities remain
separate axes.
