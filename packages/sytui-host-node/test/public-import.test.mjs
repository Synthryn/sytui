import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const declaration = readFileSync(join(import.meta.dirname, "..", "dist", "index.d.ts"), "utf8");
const runtimeEntry = readFileSync(join(import.meta.dirname, "..", "dist", "index.js"), "utf8");
const packageManifest = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"),
);

test("keeps native bridge implementation types private to the host root", async () => {
  const host = await import("../dist/index.js");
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

test("allows publication coordination only through the private host subpath", () => {
  assert.deepEqual(packageManifest.exports["./_private/native-input-publication"], {
    types: "./dist/native-input-publication-private.d.ts",
    import: "./dist/native-input-publication-private.js",
  });
  for (const name of [
    "MAX_NATIVE_INPUT_ADMISSIONS",
    "NativeInputIdleError",
    "NativeInputDisposalError",
    "attachNativeRecordHitTest",
    "getNativeInputPublicationTransport",
    "registerNativeInputPublicationTransport",
  ]) {
    assert.doesNotMatch(declaration, new RegExp(`\\b${name}\\b`, "u"));
    assert.doesNotMatch(runtimeEntry, new RegExp(`\\b${name}\\b`, "u"));
  }
});

test("keeps native StyleIR options public with its factory", () => {
  assert.match(
    declaration,
    /export type \{ NativeStyleRegistryOptions \} from "\.\/style-registry\.ts";/u,
  );
});

test("keeps supported native bridge factories public", async () => {
  const host = await import("../dist/index.js");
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
