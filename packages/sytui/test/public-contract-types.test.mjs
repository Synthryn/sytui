import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import test from "node:test";
import { resolve } from "node:path";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const TYPESCRIPT_PACKAGE = createRequire(import.meta.url).resolve("typescript");
const TYPESCRIPT_CLI = resolve(TYPESCRIPT_PACKAGE, "..", "..", "bin", "tsc");
const FIXTURE = resolve(import.meta.dirname, "fixtures/public-contract-types.ts");

test("compiled facade callables and lifecycle methods retain strict public types", () => {
  const result = spawnSync(
    process.execPath,
    [
      TYPESCRIPT_CLI,
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--target",
      "ES2022",
      "--module",
      "ESNext",
      "--moduleResolution",
      "Bundler",
      "--skipLibCheck",
      "--allowImportingTsExtensions",
      "--exactOptionalPropertyTypes",
      "--noUncheckedIndexedAccess",
      "--verbatimModuleSyntax",
      "--isolatedModules",
      FIXTURE,
    ],
    { cwd: PACKAGE_ROOT, encoding: "utf8" },
  );

  assert.equal(
    result.status,
    0,
    [result.stdout, result.stderr].filter((output) => output.length > 0).join("\n"),
  );
});
