import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalJson, compareUtf16 } from "./canonical-json.mjs";

void test("canonicalJson pins the serialized bytes of a nested sample", () => {
  const sample = {
    b: [3, { z: null, a: 'x\u00e9"' }, true],
    B: 1.5,
    a: { y: [], x: {} },
    "\ud83d\ude00": 0,
  };
  assert.equal(
    canonicalJson(sample),
    '{"B":1.5,"a":{"x":{},"y":[]},"b":[3,{"a":"x\u00e9\\"","z":null},true],"\ud83d\ude00":0}',
  );
});

void test("canonicalJson rejects values that are not JSON", () => {
  assert.throws(() => canonicalJson({ a: undefined }), /not JSON/);
});

void test("compareUtf16 orders by code unit", () => {
  assert.equal(compareUtf16("B", "a"), -1);
  assert.equal(compareUtf16("a", "a"), 0);
  assert.equal(compareUtf16("b", "a"), 1);
});
