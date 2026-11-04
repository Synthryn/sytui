import { DEFAULT_THEME, type StyleTheme } from "@sytui/core";
import { Text } from "@sytui/ui";
import { createElement } from "react";
import type { UIElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import {
  run,
  createSytuiRenderRoot,
  type SytuiRenderContext,
} from "../src/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { createSourceApp } from "../src/host-app.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.tsx";

const renderContext: SytuiRenderContext = {
  events: [],
  interaction: {
    focusedNodeId: null,
    terminalFocused: true,
    viewport: { columns: 20, rows: 4 },
  },
  previousFrame: null,
  reason: "initial",
};

function publicRenderFailure(theme: StyleTheme, root = Text({ text: "ready" })): unknown {
  try {
    createSytuiRenderRoot({ theme })(root, renderContext);
  } catch (cause: unknown) {
    return cause;
  }
  return null;
}

async function startFailure(theme: StyleTheme, render: () => UIElement): Promise<unknown> {
  const options = appOptions(new TestInput(), new TestOutput());
  const app = createSourceApp({
    ...options,
    source: { ...options.source, render },
    theme,
  });
  try {
    await app.start();
    return null;
  } catch (cause: unknown) {
    return cause;
  } finally {
    await app.close();
  }
}

async function reactFailure(operation: "start" | "run", theme: StyleTheme): Promise<unknown> {
  const options = {
    advanced: appOptions(new TestInput(), new TestOutput()).advanced,
    theme,
  };
  const element = createElement("text", { text: "ready" });
  let failure: unknown = null;
  const app = operation === "start" ? createHostedApp({ ...options, element }) : null;
  try {
    if (app === null) await run(element, options).waitUntilExit();
    else await app.start();
  } catch (cause: unknown) {
    failure = cause;
  } finally {
    await app?.close();
  }
  return failure;
}

describe("public theme render errors", () => {
  it("accepts themes that use the terminal default color without declaring it", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "public-facade-default-color-theme",
      mode: "dark",
      tokens: Object.fromEntries(
        Object.entries(DEFAULT_THEME.tokens).filter(([name]) => name !== "default"),
      ),
      branches: {},
    };

    expect(publicRenderFailure(theme)).toBeNull();
  });

  it("reports missing semantic token names without exposing custom values", () => {
    const failure = publicRenderFailure({
      ...DEFAULT_THEME,
      id: "public-facade-invalid-theme",
      mode: "dark",
      tokens: {
        surface: "black",
        text: "white",
        accent: "cyan",
        "custom-role": "untrusted-theme-value",
      },
      branches: {},
    });

    expect(failure).toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      message:
        "theme is missing required semantic tokens: canvas, raised, muted, heading, focus, selection, border, success, warning, danger",
      remedy: "start from a built-in UI theme preset and override its token values",
      redacted: true,
    });
    expect(JSON.stringify(failure)).not.toContain("untrusted-theme-value");
  });

  it("does not expose invalid theme paths in render errors", () => {
    const path = "/private/custom-theme.json";
    const failure = publicRenderFailure({ ...DEFAULT_THEME, id: path });
    const styledFailure = publicRenderFailure(
      DEFAULT_THEME,
      Text({ text: "ready", style: { paint: { foreground: path } } }),
    );

    expect(failure).toMatchObject({ code: "SYTUI_APP_RENDER_FAILURE", redacted: true });
    expect(JSON.stringify(failure)).not.toContain(path);
    expect(styledFailure).toMatchObject({ code: "SYTUI_APP_RENDER_FAILURE", redacted: true });
    expect(JSON.stringify(styledFailure)).not.toContain(path);
  });

  describe("at the public app boundary", () => {
    it.each(["start", "run"] as const)(
      "reports safe missing tokens from React %s",
      async (operation) => {
        const theme = {
          ...DEFAULT_THEME,
          id: "incomplete-custom-theme",
          mode: "dark",
          tokens: {
            surface: "black",
            text: "white",
            accent: "cyan",
            "custom-role": "untrusted-theme-value",
          },
          branches: {},
        } satisfies StyleTheme;
        const failure = await reactFailure(operation, theme);
        expect(failure).toMatchObject({
          code: "SYTUI_APP_RENDER_FAILURE",
          message:
            "theme is missing required semantic tokens: canvas, raised, muted, heading, focus, selection, border, success, warning, danger",
          remedy: "start from a built-in UI theme preset and override its token values",
          redacted: true,
        });
        const serialized = JSON.stringify(failure);
        expect(serialized).not.toContain("untrusted-theme-value");
        expect(serialized).not.toContain("/private/custom-theme.json");
      },
    );

    it("keeps unrelated render failures generic", async () => {
      const unrelated = await startFailure(DEFAULT_THEME, () => {
        throw new Error("secret-token missing required semantic tokens: canvas");
      });
      expect(unrelated).toMatchObject({
        code: "SYTUI_APP_RENDER_FAILURE",
        message: "terminal app render failed",
        redacted: true,
      });
      expect(JSON.stringify(unrelated)).not.toContain("secret-token");
    });
  });
});
