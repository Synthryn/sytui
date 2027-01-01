import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAddress } from "../../src/terminal-services/open-address.ts";

const spawn = vi.hoisted(() =>
  vi.fn<() => object>(() => ({ on: vi.fn<() => void>(), unref: vi.fn<() => void>() })),
);
vi.mock("node:child_process", () => ({ spawn }));

describe("opening a link address", () => {
  beforeEach(() => {
    for (const name of ["SSH_TTY", "SSH_CONNECTION", "SSH_CLIENT"]) vi.stubEnv(name, "");
    spawn.mockClear();
    process.stdout.isTTY = true;
  });
  afterEach(() => vi.unstubAllEnvs());

  it("passes a web address to the desktop opener as one argument", () => {
    expect(openAddress("https://example.test/a?b=1&c=$(x)", "linux")).toBe(true);
    expect(spawn).toHaveBeenCalledWith(
      "xdg-open",
      ["https://example.test/a?b=1&c=$(x)"],
      expect.anything(),
    );
  });

  it("starts the opener of Windows, never one in the folder the app was started in", () => {
    vi.stubEnv("SystemRoot", String.raw`C:\Windows`);
    expect(openAddress("https://example.test/", "win32")).toBe(true);
    expect(spawn).toHaveBeenCalledWith(
      String.raw`C:\Windows\System32\rundll32.exe`,
      ["url.dll,FileProtocolHandler", "https://example.test/"],
      expect.anything(),
    );
    spawn.mockClear();
    vi.stubEnv("SystemRoot", "");
    expect(openAddress("https://example.test/", "win32")).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("starts nothing for a program nobody watches, such as a test run", () => {
    process.stdout.isTTY = false;
    expect(openAddress("https://example.test/", "linux")).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("starts nothing for a local file, an unsafe scheme or an SSH session", () => {
    vi.stubEnv("SYTUI_FILE_LINKS", "1");
    expect(openAddress("file:///tmp/a.desktop", "linux")).toBe(false);
    expect(openAddress("javascript:alert(1)", "linux")).toBe(false);
    vi.stubEnv("SSH_TTY", "/dev/pts/1");
    expect(openAddress("https://example.test/", "linux")).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });
});
