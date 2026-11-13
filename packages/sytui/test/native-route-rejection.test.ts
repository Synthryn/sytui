import { describe, expect, it } from "vitest";
import { ACTIVE_POINTER_ERROR } from "../src/host/interaction-pointer-state.ts";
import { MULTI_CONTACT_POINTER_ERROR } from "../src/host/interaction-pointer-contract.ts";
import { tolerateNativeRouteRejection } from "../src/native-facade-input-records.ts";

describe("rejected terminal input", () => {
  it("drops a press that arrives while another contact is down", () => {
    expect(() => {
      tolerateNativeRouteRejection(ACTIVE_POINTER_ERROR, "mouse");
    }).not.toThrow();
  });

  it("drops a multi-contact sample", () => {
    expect(() => {
      tolerateNativeRouteRejection(MULTI_CONTACT_POINTER_ERROR, "mouse");
    }).not.toThrow();
  });

  it("still fails on a rejection that is not about the input itself", () => {
    expect(() => {
      tolerateNativeRouteRejection(
        { ...ACTIVE_POINTER_ERROR, code: "interaction-limit-exceeded" },
        "mouse",
      );
    }).toThrow(ACTIVE_POINTER_ERROR.remedy);
  });
});
