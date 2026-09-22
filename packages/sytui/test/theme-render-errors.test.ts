import { DEFAULT_THEME, type StyleTheme } from "@sytui/core";
import { Text } from "@sytui/ui";
import { describe, expect, it } from "vitest";

import { createSytuiRenderRoot, type SytuiRenderContext } from "../src/index.ts";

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
});
