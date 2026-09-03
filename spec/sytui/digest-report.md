# SyTUI 0.10 digest report

Contract: `sytui.core:0.10`

Hash algorithm: SHA-256 over UTF-8 bytes. All recorded digests are lowercase
64-character hexadecimal values.

## Revision decision

The immutable `sytui.core:0.9` manifest remains archived and its ledger mapping
is unchanged. Binding the revisioned typed style-parameter transport to the
native slice changes the checked cross-frontend contract boundary, so the
current contract is a new `0.10` minor revision.

The transition is auditable as:

- from: `sytui.core:0.9` manifest digest
  `e2865871bb376847b249d207da7b29bdadbd1c8c13a68a9d1b3aacb7e2e8125a`;
- to: `sytui.core:0.10` manifest digest
  `6d96460cf3d999def037c9830a843b5bec93a5f5c3d0eb963ccc08f07aea0767`;
- reason: revisioned typed style-parameter transport binds the immutable 0.9
  semantic contract to the native slice.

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
- `revision-ledger.json` retains the historical `0.1` through immutable `0.9`
  mappings and adds the current `0.10` mapping. Verification refuses earlier
  revisions before consulting the current entry.

## Recorded digests

Manifest digest:
`6d96460cf3d999def037c9830a843b5bec93a5f5c3d0eb963ccc08f07aea0767`

Vector-set digest:
`9e9511d0a7fc3e6a4919c3226a0ee8a07c0183505801170279cc1031c9c8125e`

Fixture digests:

- canonical values: `59904194162183bc660c8a0dd2b941053e67a9e0aea0b663c76da8e807ff9ca2`;
- compatibility matrix: `a25e96a5110048cc034eb0e7505238b47f393bc7dd75d7cf526b9ab04d5f60f9`;
- invalid fixtures: `90b4bcf6296a1f5f9f3ae0d28bc5b7ee97dea0dd5d9ebe68af6c9aa922a65e40`.

Schema-catalog digest:
`bafc205553d40de029f12bd42aaeefc258512c8e601b996abbd1e2c09c073d5c`

| Contract              | Revision | Semantic SHA-256                                                   | Schema SHA-256                                                     |
| --------------------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `sytui.core`          | `0.10`   | `66bbaee1d3d53901d2b1651806008b1629e7d6c4a4c931dc828946f3f7bf96e9` | `f9dfd4d3e68e3be99e5e4c59c5bcc89c39fb62081e52e5a36155d07e46d45ac6` |
| `events`              | `0.4`    | `dbf109ab8e2f172e1a6506026b7bd69d18e2f3535fdcef00db1ac9445d215eac` | `d6e1e5f2c25f70e783bd25e94e24926429409f227a4c40c1470560c8b1c4abd8` |
| `CellFrame`           | `0.2`    | `5521f70614c0d4da6eef2b01abcca03c32a4090adbeefa6726b106c9615755e0` | `0df6ec6a446c50625b497caa248bb77b7bb23a8ec745b2006ece3de50ff47ee2` |
| `TerminalTransaction` | `0.2`    | `cb3dd8ac28ceed09af2335db3aaf829b674b0e82d62e17554c5d3bcb41d0a2d3` | `ad5b403e1c384052cd336c26c74c24ed7db9141596d5e6592228995379557aae` |
| `accessibility`       | `0.4`    | `b7e0f4be58eff6caded7bb3c5adf82232114ef2656cac64faf8558f32d7b79a4` | `484dd660cbecdaba5fc8f9e0fb4111819e08a28eccca3a6321d0c10d76ad3bc4` |
| `scenarios`           | `0.2`    | `b718ca0cbb5278a92242918ab56e6870ebced64184760a6be317bce11a69f876` | `70cd294e4a09fedc2cd350b33794adab1e2d2c42d86d35c1d8d69f293ceda94f` |
| `traces`              | `0.2`    | `7f756393c3997294db9eec5e63392bf29ed89306e84bc529fbe2c93c144f5226` | `b139a5f77aafa92933d9957a42623e5b797ee5e43b9b8d1d2b5a93c03643679a` |

## Compatibility result

The current manifest negotiates exact `0.10` contract identity. The immutable
`0.9`, `0.8`, `0.7`, `0.6`, `0.5`, `0.4`, `0.3`, `0.2`, and historical `0.1` manifests
remain audit evidence and are refused as unsupported inputs. Package SemVer,
adapters, features, profiles, and observed route-generation capabilities remain
separate axes.
