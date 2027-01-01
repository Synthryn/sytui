import { afterEach, describe, expect, it, vi } from "vitest";

import { querySystemPreferences } from "../../src/env/preferences.ts";
import {
  resolveStyleEnvironment,
  type TerminalAppHostEnvironment,
} from "../../src/host/facade-style-environment.ts";

const terminal: TerminalAppHostEnvironment = {
  inputIsTTY: true,
  outputIsTTY: true,
  platform: "linux",
  rawModeAvailable: true,
  route: "direct",
  term: "xterm-256color",
  colorTerm: "truecolor",
};

describe("NO_COLOR", () => {
  it("removes colour and keeps Unicode", () => {
    const style = resolveStyleEnvironment({ environment: { ...terminal, noColor: true } });
    expect(style).toMatchObject({ noColor: true, colorDepth: "monochrome", ascii: false });
    expect(style.contrast).toBeUndefined();
  });

  it("gives way to an explicit colour setting", () => {
    const environment = { ...terminal, noColor: true };
    const style = resolveStyleEnvironment({
      environment,
      styleEnvironment: { colorDepth: "ansi256" },
    });
    expect(style).toMatchObject({ noColor: false, colorDepth: "ansi256" });
  });
});

describe("preference switches", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("reach the style environment below the app's own options", () => {
    vi.stubEnv("SYTUI_REDUCED_MOTION", "1");
    vi.stubEnv("SYTUI_CONTRAST", "more");
    vi.stubEnv("SYTUI_COLOR_SCHEME", "light");
    expect(resolveStyleEnvironment({ environment: terminal })).toMatchObject({
      reducedMotion: true,
      contrast: "more",
      colorScheme: "light",
      noColor: false,
    });
    expect(
      resolveStyleEnvironment({
        environment: terminal,
        styleEnvironment: { reducedMotion: false },
      }).reducedMotion,
    ).toBe(false);
  });

  it("draws with ASCII and holds still for a screen reader", () => {
    vi.stubEnv("SYTUI_SCREEN_READER", "1");
    expect(resolveStyleEnvironment({ environment: terminal })).toMatchObject({
      ascii: true,
      reducedMotion: true,
    });
  });

  it("name the variable when a value is wrong", () => {
    vi.stubEnv("SYTUI_CONTRAST", "high");
    expect(() => resolveStyleEnvironment({ environment: terminal })).toThrow("SYTUI_CONTRAST");
  });
});

describe("desktop preferences", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("reads macOS and GNOME answers", async () => {
    expect(await querySystemPreferences("darwin", () => Promise.resolve("1"))).toEqual({
      reducedMotion: true,
      contrast: "more",
    });
    expect(await querySystemPreferences("linux", () => Promise.resolve("false"))).toEqual({
      reducedMotion: true,
    });
  });

  it("reads the Windows switches", async () => {
    vi.stubEnv("SystemRoot", String.raw`C:\Windows`);
    expect(await querySystemPreferences("win32", () => Promise.resolve("False True"))).toEqual({
      reducedMotion: true,
      contrast: "more",
    });
    expect(await querySystemPreferences("win32", () => Promise.resolve("True False"))).toEqual({});
  });

  it("asks the PowerShell of Windows, never one in the folder the app was started in", async () => {
    const asked: string[] = [];
    const run = (command: string): Promise<string> => {
      asked.push(command);
      return Promise.resolve("False True");
    };
    vi.stubEnv("SystemRoot", String.raw`C:\Windows`);
    await querySystemPreferences("win32", run);
    vi.stubEnv("SystemRoot", "Windows");
    expect(await querySystemPreferences("win32", run)).toEqual({});
    expect(asked).toEqual([String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`]);
  });

  it("says nothing where the system has no answer", async () => {
    for (const platform of ["darwin", "linux", "win32"] as const)
      expect(await querySystemPreferences(platform, () => Promise.resolve(""))).toEqual({});
  });
});

describe("the locale", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["de_DE.ISO-8859-1", true],
    ["C", true],
    ["POSIX", true],
    ["C.UTF-8", false],
    ["de_DE.utf8@euro", false],
    ["", false],
  ])("named %o draws ASCII: %s", (locale, ascii) => {
    vi.stubEnv("LC_ALL", locale);
    vi.stubEnv("LC_CTYPE", "");
    vi.stubEnv("LANG", "");
    expect(resolveStyleEnvironment({ environment: terminal })).toMatchObject({
      ascii,
      noColor: false,
    });
  });

  it("is only a default the app's own setting overrides", () => {
    vi.stubEnv("LC_ALL", "C");
    const style = resolveStyleEnvironment({
      environment: terminal,
      styleEnvironment: { ascii: false },
    });
    expect(style.ascii).toBe(false);
  });
});
