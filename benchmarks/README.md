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
and each returned `LargeListControlFrame` must include a native frame hash, a
semantic hash, the stream revision, and visible row identities/content.
Model-only or test-renderer-only controls are not equivalent to this benchmark
boundary.

No OpenTUI dependency is included in the repository. Until a control satisfies
this interface, the host report deliberately marks the comparison as
`"not-run"` and makes no cross-framework speed claim.
