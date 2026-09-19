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

### Deterministic animation time

Component renderers expose a shared `VirtualClock` at `renderer.clock`. It
starts at zero unless `initialMicros` or an existing clock is supplied. Advance
it explicitly and then await `renderer.user.idle()`; no wall-clock sleep is
needed, and native motion policy (including reduced motion) remains the source
of animation behavior:

```ts
const renderer = testRender(MyComponent, { initialMicros: "0" });
expect(renderer.clock.advanceBy("16000")).toMatchObject({ ok: true, value: "16000" });
await renderer.user.idle();
```

`advanceBy` and `advanceTo` accept non-negative decimal microseconds and reject
backwards, overflowing, or non-finite values. Reuse one clock when several
component renderers must share the same deterministic timeline.

### Focus assertions

Use the public focus projection instead of walking scene or interaction
artifacts. `queryFocused()` returns the focused semantic node ID or `null` when
no node is focused; `assertFocus` accepts the same explicit absence value:

```ts
renderer.screen.assertFocus(null);
await renderer.user.keyboard("Tab");
renderer.screen.assertFocus("1");
```

The projection is updated by both keyboard and pointer routes, so the same
assertion can cover a focus transition through either input path.

### Authored keymaps

`testRender` accepts the same bounded command definitions used by the core
interaction registry. Authored keyboard and pointer routes are merged with
scene bindings before publication, so a focused control exercises the same
action through either input path:

```ts
const renderer = testRender(MyComponent, {
  actions: { "session.new": () => undefined },
  keymap: [
    {
      id: "session.new",
      title: "new session",
      source: "application",
      keys: ["Ctrl+K Ctrl+N", "Ctrl+N"],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    },
  ],
  keymapOptions: { timeoutMs: 1_000 },
});
```

Compiled keymaps retain their bounded timeout metadata; `keymapOptions` is
only needed when compiling raw definitions.

Invalid authored routes fail closed during renderer construction with the
existing redacted component-test diagnostic boundary.

### Keyboard/pointer parity decisions

Application-authored keyboard commands must either publish a real pointer route
or record why the command is intentionally keyboard-only. The conformance rule
checks raw or compiled application keymaps; it never invents pointer routes:

```ts
import { checkKeyboardPointerParity } from "@sytui/testing";

const parity = checkKeyboardPointerParity(
  [
    {
      id: "palette.open",
      title: "open palette",
      source: "application",
      keys: "Ctrl+P",
    },
  ],
  {
    keyboardOnly: [{ commandId: "palette.open", semanticCase: "keyboard-chord" }],
  },
);
if (!parity.ok) throw new Error(parity.error.remedy);
```

Use one of the allowlisted semantic cases (`navigation`, `text-editing`, or
`keyboard-chord`) for an intentional keyboard-only command. A missing decision
fails with the command ID and a repair suggestion. Catalogue bindings remain
outside this application-authored rule.

### Keyboard routes

`renderer.user.keyboard` accepts a named key or an object with a key and
structured modifiers. Named keys are case-insensitive. The documented names
are `Tab`, `Shift+Tab`, `ArrowLeft`, `ArrowRight`, `ArrowUp`, `ArrowDown`,
`Home`, `End`, `Enter`, `Escape`, `Space`, `Backspace`, `Delete`, `PageUp`,
`PageDown`, and `Insert`; printable characters are also accepted. Modifier
aliases are `Ctrl`/`Control`, `Alt`/`Option`, `Shift`, and `Meta`/`Command`.
For object input, use `{ key: "Tab", modifiers: ["shift"] }` rather than
encoding a modifier in `key`.

`previous` remains a compatibility spelling for the semantic reverse-focus
test action. It is not a physical terminal key; use `Shift+Tab` for a physical
route. An unrecognized name remains unchanged in the returned input receipt and
produces `keyboard.unhandledReason === "unknown-key"` when no route consumes
it. A recognized but unbound key reports `"unmatched-route"` instead.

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

The hit-test diagnostic is opt-in:

```sh
npm run benchmark --workspace=@sytui/testing -- --hit-test --focused
```

It compares native hit-test receipts with the fallback map at 1,000 and 10,000
logical regions. Native sessions are partitioned to stay within the fixture
limit, rounded-mask evidence is fallback-only, and timing is explicitly not
directly comparable. The report remains inconclusive when native capture or
pointer-capture witnesses are unavailable; both workloads must report zero
parity mismatches.

## Tailwind compatibility corpus

`createTailwindCompatibilityCorpus` materializes a checked-in Tailwind mapping
without sending labels or pattern placeholders to `compileStyle`.
`runTailwindCompatibilityCorpus` executes every token, namespace, variant, and
legacy alias under `cell` and `rich` profiles and records exact-cell, explicit
cell-fallback, semantic, and unsupported diagnostic evidence. Invalid synthetic
inventory materializations and unresolved namespace values are reported
separately from product mismatches. Route observations include cell IR/property,
semantic activation, layout approximation, and rich PaintIR witnesses rather
than treating compiler success as compatibility. Every canonical entry token,
including secondary tokens, receives its own stable probe ID.
The rich profile checks typed intent and its cell fallback only; it is not
physical pixel evidence.

The `test:fast` command runs a correctness smoke suite for quick feedback. The
full `test` command runs both the smoke and larger stress lanes:

```sh
npm run test:fast
npm run test:stress
npm test
```

The cross-language corpus runs the Rust, Node, Python, and Go adapter proofs
with one canonical fixture set. Missing or incompatible toolchains are printed
as `unavailable`; a present toolchain with a failed binding or probe fails the
run. CI builds the C ABI and PyO3 binding, then uses the strict form:

```sh
npm run test:conformance
npm run test:conformance:strict
```
