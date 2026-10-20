import { readdirSync, rmSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import {
  cleanupTestOwnedResources,
  createTestOwnedRoot,
} from "./support/process-boundary-fixtures.ts";
import {
  COLD_START_TEST_TIMEOUT_MS,
  describeChildResult,
  runConcurrentWorkerProbe,
} from "./support/process-probe.ts";

describe("Darwin private runtime process boundary", { timeout: COLD_START_TEST_TIMEOUT_MS }, () => {
  afterEach(cleanupTestOwnedResources);

  it.skipIf(process.platform !== "darwin")(
    "attests a fresh private temporary root without assuming its host alias",
    async () => {
      const home = createTestOwnedRoot("sytui-production-home-");
      const runtimeRoot = createTestOwnedRoot("sytui-production-scavenge-");
      const productionTmpRoot = createTestOwnedRoot("sytui-production-tmp-");
      const sharedUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-shared.ts", import.meta.url)),
      ).href;
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const productionSource = [
        'import { existsSync, lstatSync } from "node:fs";',
        'import { dirname } from "node:path";',
        `const { PRIVATE_RUNTIME_ROOT, isPrivateRuntimeRootAttested } = await import(${JSON.stringify(sharedUrl)});`,
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const beforeRoot = existsSync(PRIVATE_RUNTIME_ROOT);",
        "let scavengeCalls = 0;",
        "const noOpScavenge = () => { scavengeCalls += 1; };",
        "initializePrivateRuntime(noOpScavenge);",
        "const afterRoot = existsSync(PRIVATE_RUNTIME_ROOT);",
        "const target = lstatSync(PRIVATE_RUNTIME_ROOT);",
        "const configuredParent = lstatSync(process.env.TMPDIR ?? '');",
        "const runtimeParent = lstatSync(dirname(PRIVATE_RUNTIME_ROOT));",
        "process.stdout.write(JSON.stringify({ root: PRIVATE_RUNTIME_ROOT, attested: isPrivateRuntimeRootAttested(), beforeRoot, afterRoot, parentIdentity: configuredParent.dev === runtimeParent.dev && configuredParent.ino === runtimeParent.ino, notSharedRoot: !/^\\/private\\/tmp\\/sytui-private-runtime-\\d+$/u.test(PRIVATE_RUNTIME_ROOT), targetRoot: target.uid === process.getuid(), targetDirectory: target.isDirectory(), targetMode: (target.mode & 0o7777) === 0o700, scavengeCalls }));",
      ].join("\n");
      const isolatedSource = [
        'import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const orphan = mkdtempSync(join(root, 'sytui-node-worker-2000000000-'));",
        "writeFileSync(join(orphan, '.sytui-owner'), 'sytui-node-worker-owner-v1\\npid=2000000000\\nstart=orphan\\n');",
        "chmodSync(join(orphan, '.sytui-owner'), 0o600);",
        `const { isPrivateRuntimeRootAttested } = await import(${JSON.stringify(sharedUrl)});`,
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const attested = isPrivateRuntimeRootAttested();",
        "const before = existsSync(orphan);",
        "initializePrivateRuntime();",
        "process.stdout.write(JSON.stringify({ attested, before, removed: !existsSync(orphan) }));",
      ].join("\n");
      try {
        expect(readdirSync(productionTmpRoot)).toStrictEqual([]);
        const production = await runConcurrentWorkerProbe(productionSource, {
          ...process.env,
          NODE_ENV: "production",
          TMPDIR: productionTmpRoot,
          HOME: home,
          SYTUI_TEST_PRIVATE_RUNTIME_ROOT: "",
        });
        expect(production.status, describeChildResult(production)).toBe(0);
        expect(production.stderr, describeChildResult(production)).toBe("");
        const root = /^\{"root":"([^"]+)"/u.exec(production.stdout)?.[1];
        expect(root).toMatch(/\/sytui-private-runtime-\d+$/u);
        expect(production.stdout).toBe(
          JSON.stringify({
            root,
            attested: true,
            beforeRoot: false,
            afterRoot: true,
            parentIdentity: true,
            notSharedRoot: true,
            targetRoot: true,
            targetDirectory: true,
            targetMode: true,
            scavengeCalls: 1,
          }),
        );
        const isolated = await runConcurrentWorkerProbe(isolatedSource, {
          ...process.env,
          NODE_ENV: "test",
          SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
          TMPDIR: runtimeRoot,
          NODE_OPTIONS: "",
        });
        expect(isolated.status, describeChildResult(isolated)).toBe(0);
        expect(isolated.stderr, describeChildResult(isolated)).toBe("");
        expect(isolated.stdout).toBe(
          JSON.stringify({ attested: true, before: true, removed: true }),
        );
      } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(runtimeRoot, { recursive: true, force: true });
        rmSync(productionTmpRoot, { recursive: true, force: true });
      }
    },
  );
});
