import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const sharedUrl = new URL("../src/private-runtime-shared.ts", import.meta.url).href;
const source = `
import * as runtime from ${JSON.stringify(sharedUrl)};
const ensured = runtime.ensurePrivateRuntimeRoot();
const opened = runtime.openPrivateRuntimeRoot();
const matched = opened !== null && runtime.matchesPrivateRuntimeRoot(opened.descriptor, opened.identity);
if (opened !== null) runtime.closePrivateRuntimeDescriptor(opened.descriptor);
process.stdout.write(JSON.stringify({
  root: runtime.PRIVATE_RUNTIME_ROOT,
  legacy: runtime.PRIVATE_RUNTIME_LEGACY_ROOT,
  cursor: runtime.privateRuntimeCursorDirectory(),
  ensured,
  opened: opened !== null,
  matched,
  attested: runtime.isPrivateRuntimeRootAttested(),
}));
`;

describe("production private runtime environment", () => {
  it.each([0o755, 0o700])(
    "ignores NODE_ENV=test and the obsolete test-root variable (mode %i)",
    (mode) => {
      const parent = realpathSync(mkdtempSync(join(tmpdir(), "sytui-production-environment-")));
      const root = join(parent, `sytui-private-runtime-${String(process.getuid?.())}`);
      const home = join(parent, "home");
      mkdirSync(home, { mode: 0o700 });
      mkdirSync(root, { mode });
      chmodSync(root, mode);
      try {
        for (const nodeEnv of ["production", "test"]) {
          const result = spawnSync(
            process.execPath,
            ["--import", "tsx", "--input-type=module", "-e", source],
            {
              encoding: "utf8",
              env: {
                ...process.env,
                NODE_OPTIONS: "",
                NODE_ENV: nodeEnv,
                SYTUI_TEST_PRIVATE_RUNTIME_ROOT: join(parent, "attacker-selected"),
                TMPDIR: parent,
                HOME: home,
              },
              timeout: 30_000,
            },
          );
          expect(result.error).toBeUndefined();
          expect(result.status, result.stderr).toBe(0);
          expect(JSON.parse(result.stdout)).toEqual({
            root,
            legacy: parent,
            cursor: join(home, ".sytui"),
            ensured: mode === 0o700,
            opened: mode === 0o700,
            matched: mode === 0o700,
            attested: mode === 0o700,
          });
        }
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    },
  );

  it("keeps canonical-root admission mandatory with NODE_ENV=test", () => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), "sytui-relative-root-")));
    const root = `sytui-private-runtime-${String(process.getuid?.())}`;
    mkdirSync(join(parent, root), { mode: 0o700 });
    try {
      for (const nodeEnv of ["production", "test"]) {
        const environment: NodeJS.ProcessEnv = {
          ...process.env,
          NODE_ENV: nodeEnv,
          NODE_OPTIONS: "",
          TMPDIR: ".",
          HOME: parent,
        };
        delete environment.SYTUI_TEST_PRIVATE_RUNTIME_ROOT;
        const result = spawnSync(
          process.execPath,
          ["--import", import.meta.resolve("tsx"), "--input-type=module", "-e", source],
          // tsx reads TMPDIR before the script runs, so even its loader must start outside the checkout.
          { cwd: parent, encoding: "utf8", env: environment, timeout: 30_000 },
        );
        expect(result.error).toBeUndefined();
        expect(result.status, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({
          root,
          legacy: ".",
          cursor: join(parent, ".sytui"),
          ensured: false,
          opened: false,
          matched: false,
          attested: false,
        });
      }
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
