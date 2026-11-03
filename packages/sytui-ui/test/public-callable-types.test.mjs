import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import test from "node:test";
import { resolve } from "node:path";

const PACKAGE_ROOT = resolve(import.meta.dirname, "..");
const TYPESCRIPT_PACKAGE = createRequire(import.meta.url).resolve("typescript");
const TYPESCRIPT_CLI = resolve(TYPESCRIPT_PACKAGE, "..", "..", "bin", "tsc");
const FIXTURE = resolve(import.meta.dirname, "fixtures/public-callable-types.ts");
const JSX_FIXTURE = resolve(import.meta.dirname, "fixtures/catalogue-jsx-keys.tsx");
const SPREAD_FIXTURE = resolve(import.meta.dirname, "fixtures/conditional-style-spreads.tsx");
const COMPILER_ARGS = [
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
];

function compileFixture(fixture, compilerOptions = []) {
  return spawnSync(process.execPath, [...COMPILER_ARGS, ...compilerOptions, fixture], {
    cwd: PACKAGE_ROOT,
    encoding: "utf8",
  });
}

test("compiled public component callables reject unknown props", () => {
  const result = compileFixture(FIXTURE);

  assert.equal(
    result.status,
    0,
    [result.stdout, result.stderr].filter((output) => output.length > 0).join("\n"),
  );
});

test("catalogue JSX keys stay separate from exact component props", () => {
  for (const jsx of ["react-jsx", "react-jsxdev"]) {
    for (const jsxImportSource of ["sytui", "@sytui/jsx"]) {
      const result = compileFixture(JSX_FIXTURE, [
        "--jsx",
        jsx,
        "--jsxImportSource",
        jsxImportSource,
      ]);

      assert.equal(
        result.status,
        0,
        `${jsx} with ${jsxImportSource}: ${[result.stdout, result.stderr]
          .filter((output) => output.length > 0)
          .join("\n")}`,
      );
    }
  }
});

test("conditional optional style spreads compile while excess and invalid props stay rejected", () => {
  for (const jsx of ["react-jsx", "react-jsxdev"]) {
    for (const jsxImportSource of ["sytui", "@sytui/jsx"]) {
      const result = compileFixture(SPREAD_FIXTURE, [
        "--jsx",
        jsx,
        "--jsxImportSource",
        jsxImportSource,
      ]);

      assert.equal(
        result.status,
        0,
        `${jsx} with ${jsxImportSource}: ${[result.stdout, result.stderr]
          .filter((output) => output.length > 0)
          .join("\n")}`,
      );
    }
  }
});
