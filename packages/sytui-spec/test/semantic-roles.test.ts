import { describe, expect, it } from "vitest";

import {
  SEMANTIC_ROLE_SEMANTICS,
  SEMANTIC_ROLE_VALUES,
  semanticRoleSemantics,
} from "../src/index.ts";

describe("semantic role policy", () => {
  it("covers every wire role without widening the contract vocabulary", () => {
    expect(Object.keys(SEMANTIC_ROLE_SEMANTICS).toSorted()).toEqual(
      [...SEMANTIC_ROLE_VALUES].toSorted(),
    );
    for (const role of SEMANTIC_ROLE_VALUES) {
      const policy = semanticRoleSemantics(role);
      expect(policy.role).toBe(role);
      expect(Object.keys(policy.state).toSorted()).toEqual(
        ["checked", "disabled", "expanded", "selected"].toSorted(),
      );
    }
  });

  it("declares canonical control and collection state", () => {
    expect(semanticRoleSemantics("checkbox")).toMatchObject({
      primaryState: "checked",
      state: { checked: "required", disabled: "optional" },
    });
    expect(semanticRoleSemantics("radio")).toMatchObject({
      primaryState: "checked",
      state: { checked: "required", selected: "optional" },
    });
    expect(semanticRoleSemantics("switch")).toMatchObject({
      primaryState: "checked",
      state: { checked: "required" },
    });
    expect(semanticRoleSemantics("row")).toMatchObject({
      primaryState: "selected",
      state: { expanded: "optional", selected: "optional" },
    });
    expect(semanticRoleSemantics("cell")).toMatchObject({
      primaryState: "selected",
      state: { selected: "optional" },
    });
    expect(semanticRoleSemantics("option")).toMatchObject({
      primaryState: "selected",
      state: { selected: "required" },
    });
  });

  it("publishes the complete core 0.13 widget role extension", () => {
    for (const role of ["slider", "spinbutton", "group", "radiogroup", "searchbox"] as const) {
      expect(SEMANTIC_ROLE_VALUES).toContain(role);
      expect(semanticRoleSemantics(role)).toMatchObject({
        role,
        primaryState: null,
        state: { checked: "unsupported", disabled: "optional" },
        defaultLive: "off",
      });
    }
    for (const role of ["tooltip", "meter"] as const) {
      expect(SEMANTIC_ROLE_VALUES).toContain(role);
      expect(semanticRoleSemantics(role).state.disabled).toBe("unsupported");
    }
    expect(SEMANTIC_ROLE_VALUES).toContain("gridcell");
    expect(semanticRoleSemantics("gridcell")).toMatchObject({
      primaryState: "selected",
      state: { selected: "optional" },
    });
  });

  it("gives live regions safe defaults and keeps non-live roles quiet", () => {
    expect(semanticRoleSemantics("alert").defaultLive).toBe("assertive");
    expect(semanticRoleSemantics("status").defaultLive).toBe("polite");
    expect(semanticRoleSemantics("log").defaultLive).toBe("polite");
    expect(semanticRoleSemantics("toolbar").defaultLive).toBe("off");
  });

  it("returns deeply immutable state policy records", () => {
    const policy = semanticRoleSemantics("radio");
    expect(Object.isFrozen(policy)).toBe(true);
    expect(Object.isFrozen(policy.state)).toBe(true);
    expect(Object.keys(policy.state)).toHaveLength(4);
  });
});
