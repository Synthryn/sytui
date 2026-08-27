import assert from "node:assert/strict";
import { describe, it } from "vitest";

import * as testing from "@sytui/testing";

describe("packed @sytui/testing native harness import", () => {
  it("exposes the native harness contract from the public package entrypoint", () => {
    assert.equal(typeof testing.createNativeTestHarness, "function");
    assert.equal(testing.NATIVE_TEST_HARNESS_REVISION, "0.1");
    assert.equal(testing.NATIVE_TEST_CAPTURE_SCHEMA, "sytui.native-test-capture:0.1");
  });
});
