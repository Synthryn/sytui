import assert from "node:assert/strict";
import { describe, it } from "vitest";

import * as testing from "../support/conformance/index.ts";

describe("packed @sytui/testing native harness import", () => {
  it("exposes the native harness contract from the public package entrypoint", () => {
    assert.equal(typeof testing.createNativeTestHarness, "function");
    assert.equal(testing.NATIVE_TEST_HARNESS_REVISION, "0.1");
    assert.equal(testing.NATIVE_TEST_CAPTURE_SCHEMA, "sytui.native-test-capture:0.1");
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
