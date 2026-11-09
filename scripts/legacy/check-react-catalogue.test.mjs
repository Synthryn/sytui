import assert from "node:assert/strict";
import test from "node:test";
import { validateReactCatalogue } from "./check-react-catalogue.mjs";

await test("requires a binding or an explicit pending declaration for every catalogue entry", () => {
  assert.doesNotThrow(() =>
    validateReactCatalogue(["Button", "Input"], ["Button"], ["Input"], ["Button"]),
  );
  assert.throws(
    () => validateReactCatalogue(["Button", "Input"], ["Button"], [], ["Button"]),
    /lacks a React binding: Input/u,
  );
});

await test("rejects stale, duplicate and unexported binding inventory", () => {
  assert.throws(
    () => validateReactCatalogue(["Button"], ["Button"], ["Button"], ["Button"]),
    /unique and disjoint/u,
  );
  assert.throws(
    () => validateReactCatalogue(["Button"], ["Button", "Missing"], [], ["Button", "Missing"]),
    /unknown React catalogue declaration: Missing/u,
  );
  assert.throws(
    () => validateReactCatalogue(["Button"], ["Button"], [], []),
    /not exported: Button/u,
  );
});
