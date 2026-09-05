import assert from "node:assert/strict";
import { test } from "node:test";

import { pythonBindingPreflightReason } from "./cross-language-python-preflight.mjs";

await test("classifies an executable with no SyTUI binding as unavailable", () => {
  assert.equal(pythonBindingPreflightReason("missing\n"), "Python binding module is not installed");
});

await test("classifies a native binding load failure as unavailable", () => {
  assert.equal(
    pythonBindingPreflightReason("load-failed\n"),
    "Python binding module could not be loaded",
  );
});
