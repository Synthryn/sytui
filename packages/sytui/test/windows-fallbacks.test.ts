import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveStdioProcessSignals } from "../src/host/stdio-signals.ts";
import { readPrivateFile } from "../src/runtime/private-file.ts";

const directories: string[] = [];

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), "sytui-windows-"));
  directories.push(directory);
  return directory;
}

describe("on a platform like Windows", () => {
  const getuid = process.getuid;
  const platform = process.platform;

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: platform });
    process.getuid = getuid;
    vi.unstubAllEnvs();
    for (const directory of directories.splice(0)) {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("runs the shutdown when the console window is closed", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    expect(resolveStdioProcessSignals(undefined)).toContain("SIGHUP");
  });

  // Without user ids, only the user's own application data folder keeps other users out.
  it("trusts a cache file only when it is really inside LOCALAPPDATA", () => {
    const local = scratch();
    const elsewhere = scratch();
    writeFileSync(join(local, "cache"), "mine");
    writeFileSync(join(elsewhere, "cache"), "planted");
    symlinkSync(elsewhere, join(local, "link"), "junction");
    process.getuid = undefined;
    vi.stubEnv("LOCALAPPDATA", local);

    expect(readPrivateFile(join(local, "cache"))).toBe("mine");
    expect(readPrivateFile(join(elsewhere, "cache"))).toBeUndefined();
    expect(readPrivateFile(join(local, "link", "cache"))).toBeUndefined();
    expect(readPrivateFile(join(local, "absent"))).toBeUndefined();
    vi.stubEnv("LOCALAPPDATA", "");
    expect(readPrivateFile(join(local, "cache"))).toBeUndefined();
  });
});
