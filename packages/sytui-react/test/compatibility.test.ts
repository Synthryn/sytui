import { describe, expect, it } from "vitest";
import { assertReactCompatibility } from "../src/compatibility.ts";

describe("React runtime compatibility", () => {
  it("accepts the installed supported pair and stable React 19 updates", () => {
    expect(() => assertReactCompatibility()).not.toThrow();
    expect(() => assertReactCompatibility("19.3.0", "0.34.0")).not.toThrow();
    expect(() => assertReactCompatibility("19.4.2", "0.34.0")).not.toThrow();
  });

  it.each([
    ["18.3.0", "0.34.0"],
    ["19.2.0", "0.34.0"],
    ["20.0.0", "0.34.0"],
    ["19.3.0-canary", "0.34.0"],
    ["19.3.0", "0.33.0"],
    ["19.3.0", "0.34.1"],
    [null, null],
  ])("rejects react %s / reconciler %s with a stable remedy", (react, reconciler) => {
    expect(() => assertReactCompatibility(react, reconciler)).toThrowError(
      expect.objectContaining({
        code: "SYTUI_REACT_INCOMPATIBLE_VERSION",
        message:
          "SyTUI React compatibility error: requires react >=19.3.0 <20 and react-reconciler 0.34.0.",
        remedy:
          "Install react@19.3.0 and react-reconciler@0.34.0, remove incompatible overrides, and reinstall @sytui/react.",
      }),
    );
  });
});
