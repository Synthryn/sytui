import { DEFAULT_THEME } from "../src/core/style-theme.ts";
import { type StyleTheme } from "../src/core/style-types.ts";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { run } from "../src/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";
import type { SytuiTheme } from "../src/public-types-style.ts";
import { omitUndefined } from "../src/runtime/optional.ts";

const Throws = (): never => {
  throw new Error("secret-token missing required semantic tokens: canvas");
};

function runtimeTheme(theme: StyleTheme): SytuiTheme {
  const result = { ...theme, tokens: DEFAULT_THEME.tokens };
  // Exercise the runtime boundary exactly as an untyped JavaScript consumer can.
  Object.defineProperty(result, "tokens", { value: theme.tokens });
  return result;
}

async function reactFailure(
  operation: "start" | "run",
  theme: StyleTheme,
  element: Parameters<typeof createHostedApp>[0]["element"] = createElement("text", null, "ready"),
): Promise<unknown> {
  const options = omitUndefined({
    advanced: appOptions(new TestInput(), new TestOutput()).advanced,
    theme: runtimeTheme(theme),
  });
  let failure: unknown = null;
  const app =
    operation === "start" ? createHostedApp(omitUndefined({ ...options, element })) : null;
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

const incompleteTheme = {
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

describe("public theme render errors", () => {
  it("accepts themes that use the terminal default color without declaring it", async () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "public-facade-default-color-theme",
      mode: "dark",
      tokens: Object.fromEntries(
        Object.entries(DEFAULT_THEME.tokens).filter(([name]) => name !== "default"),
      ),
      branches: {},
    };

    expect(await reactFailure("start", theme)).toBeNull();
  });

  it.each(["start", "run"] as const)(
    "reports safe missing tokens from React %s",
    async (operation) => {
      const failure = await reactFailure(operation, incompleteTheme);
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

  it("does not expose an invalid theme identifier in the failure", async () => {
    const path = "/private/custom-theme.json";
    const failure = await reactFailure("start", { ...DEFAULT_THEME, id: path });

    expect(failure).toMatchObject({ code: "SYTUI_APP_RENDER_FAILURE", redacted: true });
    expect(JSON.stringify(failure)).not.toContain(path);
  });

  it("preserves unrelated render messages without misclassifying them as themes", async () => {
    const unrelated = await reactFailure("start", DEFAULT_THEME, createElement(Throws));
    expect(unrelated).toMatchObject({
      code: "SYTUI_APP_RENDER_FAILURE",
      message: "secret-token missing required semantic tokens: canvas",
      redacted: true,
    });
    expect(JSON.stringify(unrelated)).toContain("secret-token");
  });
});
