import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

describe("private runtime test setup", () => {
  it("leaves ambient sentinels untouched and removes only its owned root", () => {
    const ambientRoot = mkdtempSync(join(tmpdir(), "sytui-ambient-runtime-sentinel-"));
    const sentinel = join(ambientRoot, "sentinel");
    writeFileSync(sentinel, "preserve");
    const setupUrl = pathToFileURL(
      fileURLToPath(new URL("./private-runtime-setup.ts", import.meta.url)),
    ).href;
    const source = [
      `await import(${JSON.stringify(setupUrl)});`,
      "const root = process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT;",
      "if (root === undefined) process.exit(71);",
      "process.stdout.write(root);",
    ].join("\n");
    try {
      const result = spawnSync(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "-e", source],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            NODE_ENV: "test",
            SYTUI_TEST_PRIVATE_RUNTIME_ROOT: ambientRoot,
            TMPDIR: tmpdir(),
            NODE_OPTIONS: "",
          },
          timeout: 30_000,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      const ownedRoot = result.stdout.trim();
      expect(ownedRoot).not.toBe(ambientRoot);
      expect(existsSync(ownedRoot)).toBe(false);
      expect(existsSync(sentinel)).toBe(true);
    } finally {
      rmSync(ambientRoot, { recursive: true, force: true });
    }
  });
});
