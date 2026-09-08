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

await test("incomplete required observations fail the non-strict gate", () => {
  assert.equal(
    crossLanguageExitCode({
      probes: [passed],
      report: {
        equal: true,
        fixtures: [
          {
            status: "unsupported",
            equal: false,
            unobservedRequiredFields: ["focus"],
            requiredFields: ["focus"],
            adapters: [],
            differences: [],
          },
        ],
      },
      strict: false,
      injectedDivergence: undefined,
    }),
    1,
  );
});

await test("a false report equality fails even without a named difference", () => {
  assert.equal(
    crossLanguageExitCode({
      probes: [passed],
      report: {
        equal: false,
        fixtures: [
          {
            status: "passed",
            equal: true,
            unobservedRequiredFields: [],
            requiredFields: [],
            adapters: [],
            differences: [],
          },
        ],
      },
      strict: false,
      injectedDivergence: undefined,
    }),
    1,
  );
});

await test("injected divergence keeps its dedicated negative-control policy", () => {
  assert.equal(
    crossLanguageExitCode({
      probes: [passed],
      report: {
        equal: false,
        fixtures: [
          {
            status: "unsupported",
            equal: false,
            unobservedRequiredFields: ["focus"],
            requiredFields: ["focus"],
            adapters: [],
            differences: [{ adapterId: "node" }],
          },
        ],
      },
      strict: false,
      injectedDivergence: "node",
    }),
    0,
  );
});

await test("a cancellation mutation remains a failing observable divergence", () => {
  assert.equal(
    crossLanguageExitCode({
      probes: [passed],
      report: {
        equal: false,
        fixtures: [
          {
            status: "mismatch",
            equal: false,
            unobservedRequiredFields: [],
            requiredFields: ["cancel"],
            adapters: [{ status: "mismatch" }],
            differences: [{ adapterId: "node", field: "cancel" }],
          },
        ],
      },
      strict: false,
      injectedDivergence: undefined,
    }),
    1,
  );
});

function report(status, differences) {
  return {
    fixtures: [{ adapters: [{ adapterId: "node", status }], differences }],
  };
}
