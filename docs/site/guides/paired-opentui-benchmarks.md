# Paired SyTUI and OpenTUI benchmarks

The paired harness measures a small set of common terminal scenarios through
caller-owned adapters. It is a descriptive diagnostic, not a compatibility
claim or a performance leaderboard.

The current scenario corpus contains:

- `stack-layout`: a small column layout with regions and status text;
- `wrapped-text`: text wrapping in a narrow viewport;
- `focus-input`: keyboard focus movement and activation of two controls.

Each adapter returns layout, text, rendered lines, and input evidence. The
harness validates that evidence against the shared scenario semantics before
timing. Invalid or changing semantic output cannot contribute measurements.

## OpenTUI source pin

The metadata records the official OpenTUI source as
`https://github.com/anomalyco/opentui` at `revision871119e`. The repository does
not clone, install, vendor, or copy OpenTUI. A real run requires a checkout or
package supplied by the caller and an adapter that uses its public API.

Adapters also declare source, lockfile, and artifact SHA-256 hashes. Reports
include those identities together with runtime and environment hashes, so a
machine-readable result can be reproduced and checked for input drift.

## Adapter contract

The harness exports `PairedBenchmarkAdapter` from
`benchmarks/paired-opentui/index.ts`. A caller-owned module exports the adapter
object (or `createPairedAdapter()`):

```ts
export default {
  manifest: {
    adapterId: "my-opentui-adapter",
    adapterRevision: "0.1",
    artifactHash: "<64 lowercase hex characters>",
    engine: "opentui",
    lockHash: "<64 lowercase hex characters>",
    sourceHash: "<64 lowercase hex characters>",
    sourceRevision: "revision871119e",
  },
  run(scenario, context) {
    // Build the scenario with the supplied framework's public API and return
    // PairedObservation. Do not copy framework internals into this adapter.
  },
};
```

The SyTUI adapter uses the same contract with `engine: "sytui"`. Adapter
execution owns framework setup and teardown; the harness owns ordering,
validation, timing, and report serialization.

## Real run

Use Node 22 and provide both adapters. No network or dependency installation is
part of this command:

```sh
mise exec node@22 -- npm run benchmark:paired-opentui -- \
  --sytui-adapter ./adapters/sytui-paired.ts \
  --opentui-adapter "$OPENTUI_ROOT/adapters/opentui-paired.ts" \
  --seed 871119 --samples 20 --warmup 2 --bootstrap-resamples 2000 \
  --output benchmarks/paired-opentui/results/run.json
```

The command emits one JSON report. Timed pairs use seeded `AB`/`BA` order (the
first two pairs are deliberately one of each), and the report includes raw
samples, pair-gap diagnostics, and a deterministic 95% bootstrap interval for
the paired `sytui-minus-opentui` timing delta. There is intentionally no CI
performance threshold yet; semantic validity is the admission gate.
