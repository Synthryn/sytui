import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Windows refuses file symlinks without developer mode; a directory junction needs no right.
const LINKED =
  process.platform === "win32"
    ? { target: "../src", name: "src", cli: "src/cli.ts" }
    : { target: "../src/cli.ts", name: "sytui", cli: "sytui" };

describe("sytui cli", () => {
  it("runs when invoked through a symlink, as a package manager installs it", () => {
    const root = mkdtempSync(join(tmpdir(), "sytui-cli-"));
    try {
      symlinkSync(
        fileURLToPath(new URL(LINKED.target, import.meta.url)),
        join(root, LINKED.name),
        "junction",
      );
      const link = join(root, LINKED.cli);
      const result = spawnSync(
        process.execPath,
        ["--import", import.meta.resolve("tsx"), link, "--help"],
        { encoding: "utf8" },
      );
      expect(result.stdout).toContain("usage: sytui starter");
      expect(result.status).toBe(0);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it.each(["test", "editor-css"])("prints help for `%s --help`", (command) => {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
        command,
        "--help",
      ],
      { encoding: "utf8" },
    );
    expect(result.stdout).toContain(`sytui ${command}`);
    expect(result.status).toBe(0);
  });
});
