import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

describe("sytui cli", () => {
  it("runs when invoked through a symlink, as a package manager installs it", () => {
    const root = mkdtempSync(join(tmpdir(), "sytui-cli-"));
    try {
      const link = join(root, "sytui");
      symlinkSync(fileURLToPath(new URL("../src/cli.ts", import.meta.url)), link);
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
});
