import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const SCRIPT_ROOT = dirname(new URL(import.meta.url).pathname);
const REPOSITORY_ROOT = resolve(SCRIPT_ROOT, "..");
const GUIDE_ROOT = resolve(REPOSITORY_ROOT, "docs/site/guides");
const TYPESCRIPT_CLI = resolve(
  createRequire(import.meta.url).resolve("typescript"),
  "..",
  "..",
  "bin",
  "tsc",
);
const TSX_CLI = resolve(REPOSITORY_ROOT, "node_modules/tsx/dist/cli.mjs");
const GUIDE_FILES = [
  "responsive-layout.md",
  "forms-editor.md",
  "navigation-overlays.md",
  "tables-virtualization.md",
  "markdown-code-transcript.md",
  "themes-utilities.md",
  "testing.md",
];
const MARKDOWN_FILES = ["index.md", ...GUIDE_FILES];

function snippets(document) {
  return [...document.matchAll(/```(tsx|ts)\n([\s\S]*?)\n```/gu)].map(
    ([, language, source], index) => ({ language, source, index }),
  );
}

void test("compiles every cookbook TypeScript recipe against public packages", () => {
  const scratch = mkdtempSync(resolve(REPOSITORY_ROOT, ".cache/sytui-cookbook-"));
  try {
    for (const guideFile of MARKDOWN_FILES) {
      const document = readFileSync(resolve(GUIDE_ROOT, guideFile), "utf8");
      const guideSnippets = snippets(document);
      assert.ok(guideSnippets.length > 0, `${guideFile} has no TypeScript recipe`);
      guideSnippets.forEach(({ language, source, index }) => {
        const extension = language === "tsx" ? "tsx" : "ts";
        const fixture = resolve(scratch, `${guideFile}-${index}.${extension}`);
        writeFileSync(fixture, source, "utf8");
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
            "--jsx",
            "react-jsx",
            "--jsxImportSource",
            "sytui",
            "--types",
            "node",
            "--skipLibCheck",
            "--allowImportingTsExtensions",
            "--exactOptionalPropertyTypes",
            "--noUncheckedIndexedAccess",
            "--verbatimModuleSyntax",
            "--isolatedModules",
            fixture,
          ],
          { cwd: REPOSITORY_ROOT, encoding: "utf8" },
        );
        assert.equal(
          result.status,
          0,
          `${guideFile} recipe ${index + 1} failed:\n${result.stdout}${result.stderr}`,
        );
      });
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

void test("keeps cookbook links inside the rendered guide", () => {
  for (const guideFile of MARKDOWN_FILES) {
    const document = readFileSync(resolve(GUIDE_ROOT, guideFile), "utf8");
    for (const [, target] of document.matchAll(/\[[^\]]+\]\(([^)]+)\)/gu)) {
      const path = target.split("#", 1)[0];
      if (path.length === 0 || path.startsWith("http")) continue;
      assert.ok(existsSync(resolve(GUIDE_ROOT, path)), `${guideFile} links to missing ${target}`);
    }
  }
});

void test("executes the featured testing recipe", () => {
  const scratch = mkdtempSync(resolve(REPOSITORY_ROOT, ".cache/sytui-cookbook-run-"));
  try {
    const document = readFileSync(resolve(GUIDE_ROOT, "testing.md"), "utf8");
    const recipe = snippets(document)[0];
    assert.ok(recipe !== undefined, "testing.md has no executable recipe");
    const fixture = resolve(scratch, "testing-recipe.tsx");
    writeFileSync(fixture, recipe.source, "utf8");
    const result = spawnSync(process.execPath, [TSX_CLI, fixture], {
      cwd: REPOSITORY_ROOT,
      encoding: "utf8",
    });
    assert.equal(
      result.status,
      0,
      `testing recipe execution failed:\n${result.stdout}${result.stderr}`,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
