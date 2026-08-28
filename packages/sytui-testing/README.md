# @sytui/testing

Deterministic testing utilities for SyTUI applications and adapters.

The package provides five complementary layers:

- scenario loading, replay, seeded clocks, minimization, structural diffs, and
  reviewed golden artifacts
- headless component rendering with semantic, accessibility, frame, screen,
  keyboard, pointer, text, paste, resize, and command assertions
- bounded diagnostics and privacy-safe replay artifacts
- the native Rust session harness used by product tests
- the Tier A benchmark harness used by the standalone benchmark entrypoint

All test helpers use injected clocks, routes, capabilities, and observations.
They do not open a terminal, start a PTY, sleep on wall time, or depend on
credentials or network access. Call `dispose` on component renderers when a
test completes.

## Native session example

`createNativeTestHarness` runs the built Rust Node-API session without a PTY or
network. It provides a virtual clock, bounded event/output drains, and
terminal input injection. Captures include stable canonical JSON and a SHA-256
digest for reviewed goldens:

```ts
const harness = createNativeTestHarness({
  viewport: { columns: 80, rows: 24 },
  initialMicros: "0",
});
try {
  harness.clock.advanceTo("1000");
  harness.terminal.key("Enter");
  harness.terminal.text("ready");
  const capture = await harness.capture();
  expect(capture.canonicalJson).toBe(expectedGolden);
} finally {
  harness.dispose();
}
```

The harness accepts encoded native mutation batches through `commit`; product
tests should obtain those bytes from the public renderer rather than encoding
private protocol records themselves.

## Component example

```ts
const renderer = testRender(MyComponent, {
  viewport: { columns: 80, rows: 24 },
});

await renderer.user.keyboard("Enter");
await renderer.user.text("draft");
await renderer.user.resize(100, 30);
expect(renderer.screen.captureText()).toContain("draft");
renderer.dispose();
```

## Scenarios and diagnostics

`loadScenario`, `replayScenario`, `minimizeScenario`, and the diagnostic
helpers operate on the versioned SyTUI scenario and trace contracts. Golden
updates require an explicit reason, contract revision, profile, and reviewed
diff:

```sh
npm run golden:update -- --input scenario.json --output golden.json \
  --reason "reviewed behavior change" --contract scenarios:0.2 \
  --profile default --reviewed-diff
```

## Benchmarks

The package exports `runTierABenchmarks` for deterministic diagnostics. Run the
single reusable suite from the repository root with:

```sh
npm run benchmark
```

The benchmark covers initial render, small and large updates, input-to-visible
updates, Unicode-heavy layout, and bounded long-session memory behavior. Its
measurements are diagnostic; they are not release claims.

The normal package test command runs a fast correctness smoke suite. Run the
larger Tier A and dirty-equivalence workloads explicitly, or run both lanes:

```sh
npm run test:stress
npm run test:all
```
