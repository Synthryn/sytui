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

function publicRenderFailure(theme: StyleTheme): unknown {
  try {
    createSytuiRenderRoot({ theme })(Text({ text: "ready" }), renderContext);
  } catch (cause: unknown) {
    return cause;
  }
  return null;
}

describe("public theme render errors", () => {
  it("reports missing semantic tokens without exposing custom values", () => {
    const failure = publicRenderFailure({
      ...DEFAULT_THEME,
      id: "public-facade-incomplete-theme",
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
        "theme is missing required semantic tokens: default, canvas, raised, muted, heading, focus, selection, border, success, warning, danger",
      remedy: "start from a built-in UI theme preset and override its token values",
      redacted: true,
    });
    expect(JSON.stringify(failure)).not.toContain("untrusted-theme-value");
  });

  it("does not expose invalid theme paths in render errors", () => {
    const path = "/private/custom-theme.json";
    const failure = publicRenderFailure({ ...DEFAULT_THEME, id: path });

    expect(failure).toMatchObject({ code: "SYTUI_APP_RENDER_FAILURE", redacted: true });
    expect(JSON.stringify(failure)).not.toContain(path);
  });
});
