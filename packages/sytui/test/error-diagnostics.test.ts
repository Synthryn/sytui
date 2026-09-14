import { describe, expect, it } from "vitest";
import {
  createSytuiFailureDiagnostic,
  isSytuiFailureDiagnostic,
  MAX_LOCAL_FAILURE_DIAGNOSTIC_BYTES,
  MAX_LOCAL_FAILURE_DIAGNOSTIC_DEPTH,
  type SytuiFailureDiagnosticOptions,
} from "../src/error-diagnostics.ts";
import { SytuiAppError } from "../src/errors.ts";

describe("local failure diagnostics", () => {
  it("keeps themed render failures component-aware without changing the public error", () => {
    const failure = new SytuiAppError({
      code: "SYTUI_APP_RENDER_FAILURE",
      message: "SYTUI_THEME_UNRESOLVED",
      remedy: "choose a declared theme token",
    });

    const diagnostic = createSytuiFailureDiagnostic(failure, {
      enabled: true,
      component: "Dashboard",
      ancestry: ["App", "Workspace", "Dashboard"],
    });

    expect(diagnostic).toEqual({
      code: "SYTUI_APP_RENDER_FAILURE",
      stage: "render",
      category: "theme",
      component: "Dashboard",
      ancestry: ["App", "Workspace", "Dashboard"],
      remedy: "choose a declared theme token",
    });
    expect(failure.message).toBe("SYTUI_THEME_UNRESOLVED");
    expect(failure).not.toHaveProperty("diagnostic");
  });

  it("reports input failures with bounded component ancestry", () => {
    const diagnostic = createSytuiFailureDiagnostic(
      new SytuiAppError({
        code: "SYTUI_APP_INPUT_FAILURE",
        message: "terminal input dispatch failed",
        remedy: "repair the input controller",
      }),
      {
        enabled: true,
        component: "TextInput",
        ancestry: Array.from({ length: 100 }, (_, index) => `Layer${index}`),
      },
    );

    expect(diagnostic?.stage).toBe("input");
    expect(diagnostic?.category).toBe("input");
    expect(diagnostic?.component).toBe("TextInput");
    expect(diagnostic?.ancestry).toHaveLength(MAX_LOCAL_FAILURE_DIAGNOSTIC_DEPTH);
  });

  it("does not inspect or expose local context when diagnostics are disabled", () => {
    const diagnostic = createSytuiFailureDiagnostic(
      new SytuiAppError({
        code: "SYTUI_APP_RENDER_FAILURE",
        message: "private render failure",
      }),
      {
        component: "SecretComponent",
        ancestry: ["PrivateBoundary"],
      },
    );

    expect(diagnostic).toBeNull();

    const redacted = createSytuiFailureDiagnostic(
      new SytuiAppError({
        code: "SYTUI_APP_RENDER_FAILURE",
        message: "render failed",
        remedy: "repair s.e.c.r.e.t",
      }),
      {
        enabled: true,
        component: "api.key",
        ancestry: ["Root", "/private/project", "s.e.c.r.e.t", "client-secret"],
      },
    );
    expect(redacted).toMatchObject({
      component: null,
      ancestry: ["Root"],
      remedy: "repair the render boundary and try again",
    });
    expect(JSON.stringify(redacted)).not.toContain("private");
    expect(JSON.stringify(redacted)).not.toContain("secret");
  });

  it("fails closed for hostile values, paths, secrets, and forged options", () => {
    const component = new Proxy(
      {},
      {
        getOwnPropertyDescriptor: () => {
          throw new Error("component getter should not escape");
        },
      },
    );
    const options = new Proxy<SytuiFailureDiagnosticOptions>(
      {
        enabled: true,
        stage: "render",
        component,
        ancestry: ["Root", "/private/secret", "Bearer super-secret"],
      },
      {
        get: () => {
          throw new Error("hostile options getter");
        },
      },
    );

    const diagnostic = createSytuiFailureDiagnostic(
      new SytuiAppError({
        code: "SYTUI_APP_RENDER_FAILURE",
        message: "render failed",
        remedy: "/private/project?token=secret",
      }),
      options,
    );

    expect(diagnostic).toBeNull();
  });

  it("bounds the complete report and freezes its data", () => {
    const diagnostic = createSytuiFailureDiagnostic(
      new SytuiAppError({
        code: "SYTUI_APP_INPUT_FAILURE",
        message: "input failed",
        remedy: "x".repeat(256),
      }),
      {
        enabled: true,
        component: "A".repeat(256),
        ancestry: Array.from({ length: 8 }, () => "B".repeat(256)),
      },
    );

    expect(diagnostic).not.toBeNull();
    expect(isSytuiFailureDiagnostic(diagnostic)).toBe(true);
    expect(Object.isFrozen(diagnostic)).toBe(true);
    expect(Object.isFrozen(diagnostic?.ancestry)).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(diagnostic)).byteLength).toBeLessThanOrEqual(
      MAX_LOCAL_FAILURE_DIAGNOSTIC_BYTES,
    );
  });
});
