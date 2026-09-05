import assert from "node:assert/strict";
import { test } from "node:test";

import { crossLanguageExitCode } from "./cross-language-exit-status.mjs";

const unavailable = { adapterId: "python", status: "unavailable" };
const passed = { adapterId: "rust", status: "passed" };

await test("an available mismatch fails even when another adapter is unavailable", () => {
  assert.equal(
    crossLanguageExitCode({
      probes: [passed, unavailable],
      report: report("mismatch", [{ adapterId: "node" }]),
      strict: false,
      injectedDivergence: undefined,
    }),
    1,
  );
});

await test("non-strict mode tolerates only unavailable adapters", () => {
  const input = {
    probes: [passed, unavailable],
    report: report("unavailable", []),
    injectedDivergence: undefined,
  };
  assert.equal(crossLanguageExitCode({ ...input, strict: false }), 0);
  assert.equal(crossLanguageExitCode({ ...input, strict: true }), 1);
});

function report(status, differences) {
  return {
    fixtures: [{ adapters: [{ adapterId: "node", status }], differences }],
  };
}
