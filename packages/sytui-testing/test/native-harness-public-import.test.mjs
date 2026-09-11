import assert from "node:assert/strict";
import { describe, it } from "vitest";

import * as testing from "@sytui/testing";

describe("packed @sytui/testing native harness import", () => {
  it("exposes the native harness contract from the public package entrypoint", () => {
    assert.equal(typeof testing.createNativeTestHarness, "function");
    assert.equal(testing.NATIVE_TEST_HARNESS_REVISION, "0.1");
    assert.equal(testing.NATIVE_TEST_CAPTURE_SCHEMA, "sytui.native-test-capture:0.1");
  });

  it("exposes the Tailwind compatibility corpus from the public package entrypoint", () => {
    assert.equal(typeof testing.createTailwindCompatibilityCorpus, "function");
    assert.equal(typeof testing.materializeTailwindCompatibilityToken, "function");
    assert.equal(typeof testing.runTailwindCompatibilityCorpus, "function");
    assert.equal(testing.TAILWIND_COMPATIBILITY_CORPUS_REVISION, "0.1");
    assert.equal(testing.materializeTailwindCompatibilityToken(".bg-*"), "bg-1");
    assert.equal(testing.materializeTailwindCompatibilityToken("bg-[#0a141e]"), "bg-[#0a141e]");
  });

  it("exposes focus assertions from the public package entrypoint", () => {
    assert.equal(typeof testing.assertScreenFocus, "function");
    assert.equal(typeof testing.queryFocused, "function");
  });

  it("exposes keyboard/pointer parity conformance from the public package entrypoint", () => {
    assert.equal(typeof testing.checkKeyboardPointerParity, "function");
    assert.deepEqual(testing.KEYBOARD_ONLY_SEMANTIC_CASES, [
      "navigation",
      "text-editing",
      "keyboard-chord",
    ]);

    const malformed = testing.checkKeyboardPointerParity([
      {
        id: "app.malformed",
        title: "malformed",
        source: "application",
        keys: "Enter",
        pointerRoutes: [{}],
      },
    ]);
    assert.equal(malformed.ok, false);
    assert.equal(malformed.error?.code, "SYTUI_POINTER_PARITY_INVALID_INPUT");

    const empty = testing.checkKeyboardPointerParity([
      {
        id: "app.empty",
        title: "empty",
        source: "application",
        keys: "Enter",
        pointerRoutes: [],
      },
    ]);
    assert.equal(empty.ok, false);
    assert.equal(empty.error?.code, "SYTUI_POINTER_PARITY_MISSING_DECISION");
  });
});
