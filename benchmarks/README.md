# SyTUI benchmark fixtures

## Large-list host benchmark

`large-list-fixture.ts` is the stable input contract for the large-list
comparison control. It fixes 10,000 logical rows, 40 stream revisions, 180
forward moves, a pointer jump to row 9,876, and six resizes including a
20-column viewport. `large-list-host.ts` runs that fixture through the
component test renderer and the native host in one persistent session, then
invokes the independent native control executable in another persistent
process.

Run the host evidence explicitly:

```sh
npm run benchmark --workspace=@sytui/testing -- --large-list
```

The JSON report contains raw fixture and environment data for both hosts, warm
phase median and p95 timings, process RSS (which includes JavaScript and native
memory), lazy source-read and materialized-row bounds, semantic hashes, frame
hashes, and representative wide and 20-column captures from both hosts.
`--focused` selects one un-warmed sample for quick diagnosis; it is not a
performance gate.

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

`large-list-control.ts` is the repository's canonical external native control.
The host sends one frozen fixture and exact operation list over a bounded JSON
process boundary; the control keeps one native session for warmup and measured
samples. `runLargeListControlAdapter(...)` validates the returned checkpoints
before the host compares them. A custom executable can be selected with the
`controlExecutable`, `controlArguments`, and `controlCwd` benchmark options.
The helper rejects a control unless it returns the initial, final-stream,
final-move, pointer-jump, and six resize checkpoints with matching row
identities/content and semantic hashes. It also checks that text and native
spans contain the active row plus an adjacent visible row, validates the native
span/cell bijection and viewport dimensions, and recomputes the canonical text,
frame, and native-frame hashes from the supplied data. Host chrome may clip the
remainder of a logical viewport, so this check does not claim that every
materialized row is visible. Missing native witnesses, malformed or mismatched
hashes, forged rows, incomplete checkpoints, stale request identities, and
adapter failures are rejected before comparison evidence is accepted.
The hashes are consistency digests for bounded supplied evidence, not a
cryptographic attestation of the external process. The native frame's
`frameId` remains a canonical unsigned 64-bit identity inside that evidence.

The executable binding and fixture/operation digests are consistency bindings
for the invoked run. Hashes remain consistency digests for bounded supplied
evidence, not cryptographic attestation of the external process. Cross-host
semantic parity is reported only after the external native witness set passes
validation and matches the SyTUI host checkpoints.
