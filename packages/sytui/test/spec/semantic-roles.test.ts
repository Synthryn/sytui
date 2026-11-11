import { describe, expect, it } from "vitest";

import {
  SEMANTIC_ROLE_SEMANTICS,
  SEMANTIC_ROLE_VALUES,
  semanticRoleSemantics,
  validateContractValue,
} from "../../src/spec/index.ts";

describe("semantic role policy", () => {
  it("covers every wire role without widening the contract vocabulary", () => {
    expect(Object.keys(SEMANTIC_ROLE_SEMANTICS).toSorted()).toEqual(
      [...SEMANTIC_ROLE_VALUES].toSorted(),
    );
    for (const role of SEMANTIC_ROLE_VALUES) {
      const policy = semanticRoleSemantics(role);
      expect(policy.role).toBe(role);
      expect(Object.keys(policy.state).toSorted()).toEqual(
        [
          "activeDescendant",
          "checked",
          "current",
          "disabled",
          "expanded",
          "invalid",
          "level",
          "modal",
          "multiselectable",
          "orientation",
          "posInSet",
          "pressed",
          "readOnly",
          "required",
          "selected",
          "setSize",
          "sort",
        ].toSorted(),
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
    expect(Object.keys(policy.state)).toHaveLength(17);
  });
});

const node = (state: Record<string, unknown>) => ({
  spec: { contractId: "accessibility", revision: "0.8" },
  sessionGeneration: "1",
  revision: "1",
  focusedNodeId: null,
  nodes: [
    {
      id: "1",
      parentId: null,
      role: "checkbox",
      name: "All",
      description: null,
      value: null,
      state: { checked: "mixed", disabled: false, expanded: null, selected: false, ...state },
      relationships: [],
      actions: ["activate"],
      textRange: null,
      bounds: null,
      redacted: false,
    },
  ],
  textualProjection: [{ nodeId: "1", order: 0, text: "All, checkbox" }],
  liveUpdates: [],
  fullResync: true,
});

describe("accessibility 0.7 state extension", () => {
  it("accepts invalid, readOnly and required on editable roles and pressed on button only", () => {
    for (const role of ["textbox", "searchbox", "checkbox", "combobox", "spinbutton"] as const) {
      const { state } = semanticRoleSemantics(role);
      expect([role, state.invalid, state.readOnly, state.required]).toEqual([
        role,
        "optional",
        "optional",
        "optional",
      ]);
    }
    expect(semanticRoleSemantics("button").state.pressed).toBe("optional");
    expect(semanticRoleSemantics("checkbox").state.pressed).toBe("unsupported");
    expect(semanticRoleSemantics("link").state.invalid).toBe("unsupported");
    expect(semanticRoleSemantics("link").state.disabled).toBe("optional");
  });

  it("admits the 0.8 roles and state keys only where ARIA defines them", () => {
    for (const role of ["menuitemcheckbox", "menuitemradio"] as const) {
      expect(semanticRoleSemantics(role)).toMatchObject({
        primaryState: "checked",
        state: { checked: "required", posInSet: "optional" },
      });
    }
    expect(semanticRoleSemantics("alertdialog").state.modal).toBe("optional");
    expect(semanticRoleSemantics("navigation").state.modal).toBe("unsupported");
    expect(semanticRoleSemantics("combobox").state.activeDescendant).toBe("optional");
    expect(semanticRoleSemantics("columnheader").state.sort).toBe("optional");
    expect(semanticRoleSemantics("button").state.sort).toBe("unsupported");
    const ok = (state: Record<string, unknown>) =>
      validateContractValue(
        "AccessibilitySnapshot",
        node({ activeDescendant: "1", level: 2, ...state }),
      ).ok;
    expect(ok({ current: "page", orientation: "vertical", sort: "other" })).toBe(true);
    expect(ok({ activeDescendant: "9" })).toBe(false);
    expect(ok({ level: 0 })).toBe(false);
    expect(ok({ orientation: "diagonal" })).toBe(false);
  });

  it("admits mixed checked state and optional keys, and rejects unknown checked values", () => {
    expect(
      validateContractValue(
        "AccessibilitySnapshot",
        node({ invalid: true, pressed: null, readOnly: false, required: true }),
      ).ok,
    ).toBe(true);
    expect(validateContractValue("AccessibilitySnapshot", node({ checked: "partial" })).ok).toBe(
      false,
    );
    expect(validateContractValue("AccessibilitySnapshot", node({ invalid: "yes" })).ok).toBe(false);
  });
});
