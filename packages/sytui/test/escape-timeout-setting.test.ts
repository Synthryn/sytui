import { afterEach, describe, expect, it, vi } from "vitest";
import { escapeTimeoutSetting } from "../src/env/env.ts";

describe("SYTUI_ESCAPE_TIMEOUT_MS", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["300", 300],
    ["", undefined],
    ["0", undefined],
    ["-1", undefined],
    ["1.5", undefined],
    ["slow", undefined],
  ])("reads %j as %s", (value, expected) => {
    vi.stubEnv("SYTUI_ESCAPE_TIMEOUT_MS", value);
    expect(escapeTimeoutSetting()).toBe(expected);
  });
});
