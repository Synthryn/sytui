import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const declaration = readFileSync(join(import.meta.dirname, "..", "dist", "index.d.ts"), "utf8");
const host = await import("../dist/index.js");

test("keeps native bridge implementation types private to the host root", () => {
  for (const name of [
    "NativeCustomPaintMutationReceipt",
    "NativeCustomPaintMutationRequest",
    "NativeCustomPaintNodeValue",
    "NativeCustomPaintRegistryHandle",
    "NativeStyleRegistryConstructor",
    "NativeStyleRegistryHandle",
    "NativeStyleRegistryRegistrationInput",
  ]) {
    assert.equal(name in host, false, `private host type leaked at runtime: ${name}`);
    assert.doesNotMatch(declaration, new RegExp(`\\b${name}\\b`, "u"));
  }
});

test("keeps native StyleIR options public with its factory", () => {
  assert.match(
    declaration,
    /export type \{ NativeStyleRegistryOptions \} from "\.\/style-registry\.ts";/u,
  );
});

test("keeps supported native bridge factories public", () => {
  for (const name of [
    "createNativeCustomPaintRegistry",
    "commitNativeCustomPaint",
    "submitNativeCustomPaint",
    "createNativeStyleRegistry",
    "nativeStyleRegistry",
  ]) {
    assert.equal(typeof host[name], "function", `missing host export: ${name}`);
  }
});
