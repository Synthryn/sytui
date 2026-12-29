import assert from "node:assert/strict";
import test from "node:test";
import { sizeProblems } from "./native-size.mjs";

const fonts = new Map([["a.ttf", Buffer.from("FONT-A")]]);
const module = (text) => Buffer.from(text);

void test("a font embedded twice or left out fails", () => {
  assert.deepEqual(sizeProblems("m", module("..FONT-A.."), fonts, 100), []);
  assert.match(sizeProblems("m", module("FONT-A.FONT-A"), fonts, 100)[0], /a\.ttf 2 times/u);
  assert.match(sizeProblems("m", module("nothing"), fonts, 100)[0], /a\.ttf 0 times/u);
});

void test("a module above its budget fails", () => {
  assert.match(sizeProblems("m", module("FONT-A"), fonts, 5)[0], /above the budget of 5/u);
});
