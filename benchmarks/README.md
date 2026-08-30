# SyTUI benchmark fixtures

## Large-list host benchmark

`large-list-fixture.ts` is the stable input contract for the large-list
comparison control. It fixes 10,000 logical rows, 40 stream revisions, 180
forward moves, a pointer jump to row 9,876, and six resizes including a
20-column viewport. `large-list-host.ts` runs that fixture through the
component test renderer and the native host in one persistent session.

Run the host evidence explicitly:

```sh
npm run benchmark --workspace=@sytui/testing -- --large-list
```

The JSON report contains the verified native artifact/environment identity,
warm phase median and p95 timings, process RSS (which includes JavaScript and
native memory), lazy source-read and materialized-row bounds, semantic hashes,
frame hashes, and text captures. `--focused` selects one un-warmed sample for
quick diagnosis; it is not a performance gate.

## Comparison control interface

An external control must implement `LargeListControlAdapter` and use the exact
fixture operations returned by `largeListControlOperations()`. Its `boundary`
must be `"native-frame"`, it must keep one persistent host session for a run,
and each returned `LargeListControlFrame` must include a bounded native-frame
witness (`frameId`, dimensions, spans, cells, and cursor), the stream revision,
visible row identities/content, and text, semantic, frame, and native-frame
hashes. The native-frame dimensions and complete cell table must match the
declared viewport. Model-only or test-renderer-only controls are not equivalent
to this benchmark boundary.

Run an external control through `runLargeListControlAdapter(...)`. The helper
passes a frozen fixture and operation list, then rejects a control unless it
returns the initial, final-stream, final-move, pointer-jump, and six resize
checkpoints with matching row identities/content and semantic hashes. It also
checks that text and native spans contain the active row plus an adjacent
visible row, validates the native span/cell bijection and viewport dimensions,
and recomputes the canonical text, frame, and native-frame hashes from the
supplied data. Host chrome may clip the remainder of a logical viewport, so
this check does not claim that every materialized row is visible. Missing native witnesses,
malformed or mismatched hashes, forged rows, incomplete checkpoints, and
adapter failures are rejected before comparison evidence is accepted.
The hashes are consistency digests for bounded supplied evidence, not a
cryptographic attestation of the external process. The native frame's
`frameId` remains a canonical unsigned 64-bit identity inside that evidence.

No OpenTUI dependency is included in the repository. Until a control satisfies
this interface, the host report deliberately marks the comparison as
`"not-run"` and makes no cross-framework speed claim.
