# @sytui/testing

Deterministic testing utilities for SyTUI adapters and the native session.

The package provides three layers:

- scenario loading, replay, seeded clocks, minimization, structural diffs, and
  reviewed golden artifacts
- capture-provenance validation and keyboard/pointer parity conformance
- the native Rust session harness used by product tests

Application tests should use `render`, `screen` and `user` from `sytui/testing`.
All helpers use injected clocks and observations; they do not open a terminal,
start a PTY, sleep on wall time, or depend on credentials or network access.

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

## Keyboard/pointer parity decisions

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
fails with the command ID and a repair suggestion. 

## Scenarios

`loadScenario`, `replayScenario`, `minimizeScenario` operate on the versioned SyTUI scenario and trace contracts. Golden
updates require an explicit reason, contract revision, profile, and reviewed
diff:

```sh
npm run golden:update -- --input scenario.json --output golden.json \
  --reason "reviewed behavior change" --contract scenarios:0.2 \
  --profile default --reviewed-diff
```

The `test:fast` command runs a correctness smoke suite for quick feedback. The
full `test` command runs both the smoke and larger stress lanes:

```sh
npm run test:fast
npm run test:stress
npm test
```
