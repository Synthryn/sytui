import { describe, expect, it } from "vitest";

import { selectPlatformProfile } from "../../src/host/index.ts";

const base = {
  inputIsTTY: true,
  noColor: false,
  outputIsTTY: true,
  platform: "linux",
  rawModeAvailable: true,
} as const;

describe("platform selection for unrecognized TERM names", () => {
  it.each(["wezterm", "alacritty", "foot", "xterm-ghostty", "rex"])(
    "admits %s as an interactive cursor-addressed terminal",
    (term) => {
      expect(selectPlatformProfile({ ...base, term })).toMatchObject({
        kind: "posix-tty",
        rawMode: true,
        modes: { cursor: true },
      });
    },
  );

  it.each(["ssh", "tmux", "zellij", "screen"] as const)(
    "admits an unrecognized TERM over %s",
    (route) => {
      expect(selectPlatformProfile({ ...base, term: "wezterm", route })).toMatchObject({
        kind: "posix-tty",
        route,
        modes: { cursor: true },
      });
    },
  );

  it("still refuses the unknown placeholder", () => {
    expect(selectPlatformProfile({ ...base, term: "unknown", route: "ssh" }).kind).toBe("plain");
  });
});
