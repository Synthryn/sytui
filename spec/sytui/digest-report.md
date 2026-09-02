# SyTUI 0.9 digest report

Contract: `sytui.core:0.9`

Hash algorithm: SHA-256 over UTF-8 bytes. All recorded digests are lowercase
64-character hexadecimal values.

## Revision decision

The immutable `sytui.core:0.8` manifest remains archived and its ledger mapping
is unchanged. Adding canonical overflow axis policies, hidden containment, and
checked cell scrollbar gutters changes the checked scene schema, so the current
contract is a new `0.9` minor revision. Legacy shorthand clip scrolling remains
available only through the compatibility path; explicitly authored visible or
clip axes do not accept scroll offsets.

The transition is auditable as:

- from: `sytui.core:0.8` manifest digest
  `ce03953d55e5a3e270c256e9cba84a335c4c6f4f43ea8bac6b1b233d7af4ce01`;
- to: `sytui.core:0.9` manifest digest
  `e2865871bb376847b249d207da7b29bdadbd1c8c13a68a9d1b3aacb7e2e8125a`;
- reason: overflow axis policies and checked cell scrollbar gutters extend the
  immutable 0.8 scene schema while preserving explicit authoring and legacy
  compatibility boundaries.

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
- `revision-ledger.json` retains the historical `0.1` through immutable `0.8`
  mappings and adds the current `0.9` mapping. Verification refuses earlier
  revisions before consulting the current entry.

## Recorded digests

Manifest digest:
`e2865871bb376847b249d207da7b29bdadbd1c8c13a68a9d1b3aacb7e2e8125a`

Vector-set digest:
`9fb9aa80a07ff4539f55eaa00c2724131ee3bfcac01f9ce31578678d97bd4787`

Fixture digests:

- canonical values: `5e9f0d9b07ee58a0a5514d7c889a0d2e53a873f9dd5d0c7355d062d7a1b91b87`;
- compatibility matrix: `be614eb8c891b805ba9f9de52e87ef32fd1b6d4c01e762265a864cbc8a25cd36`;
- invalid fixtures: `a41e4676a0c3c5953174be91854effc8ea8e5aafef6df3aa5d5b2f8642a51ef4`.

Schema-catalog digest:
`230f434e305d5e2aab4abc9e2d8a283366053df59608146aaaa339db802025cf`

| Contract              | Revision | Semantic SHA-256                                                   | Schema SHA-256                                                     |
| --------------------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `sytui.core`          | `0.9`    | `adb11ea6d4326b16ebf452aed7c0cb6b79b977fec865fdbdbdb9173ca276e066` | `6beceff5f70b33b257d4b24333eb2fa5121a39d6593ce56ef558f17671ee3e47` |
| `events`              | `0.4`    | `dbf109ab8e2f172e1a6506026b7bd69d18e2f3535fdcef00db1ac9445d215eac` | `d6e1e5f2c25f70e783bd25e94e24926429409f227a4c40c1470560c8b1c4abd8` |
| `CellFrame`           | `0.2`    | `5521f70614c0d4da6eef2b01abcca03c32a4090adbeefa6726b106c9615755e0` | `0df6ec6a446c50625b497caa248bb77b7bb23a8ec745b2006ece3de50ff47ee2` |
| `TerminalTransaction` | `0.2`    | `cb3dd8ac28ceed09af2335db3aaf829b674b0e82d62e17554c5d3bcb41d0a2d3` | `ad5b403e1c384052cd336c26c74c24ed7db9141596d5e6592228995379557aae` |
| `accessibility`       | `0.4`    | `b7e0f4be58eff6caded7bb3c5adf82232114ef2656cac64faf8558f32d7b79a4` | `484dd660cbecdaba5fc8f9e0fb4111819e08a28eccca3a6321d0c10d76ad3bc4` |
| `scenarios`           | `0.2`    | `b718ca0cbb5278a92242918ab56e6870ebced64184760a6be317bce11a69f876` | `70cd294e4a09fedc2cd350b33794adab1e2d2c42d86d35c1d8d69f293ceda94f` |
| `traces`              | `0.2`    | `7f756393c3997294db9eec5e63392bf29ed89306e84bc529fbe2c93c144f5226` | `b139a5f77aafa92933d9957a42623e5b797ee5e43b9b8d1d2b5a93c03643679a` |

## Compatibility result

The current manifest negotiates exact `0.9` contract identity. The immutable
`0.8`, `0.7`, `0.6`, `0.5`, `0.4`, `0.3`, `0.2`, and historical `0.1` manifests
remain audit evidence and are refused as unsupported inputs. Package SemVer,
adapters, features, profiles, and observed route-generation capabilities remain
separate axes.
