import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const SCRIPT_ROOT = dirname(new URL(import.meta.url).pathname);
const REPOSITORY_ROOT = resolve(SCRIPT_ROOT, "..");
const SITE_ROOT = resolve(REPOSITORY_ROOT, "docs/site");
const GUIDE_ROOT = resolve(SITE_ROOT, "guides");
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
  "website-chat.md",
  "forms-editor.md",
  "navigation-overlays.md",
  "tables-virtualization.md",
  "markdown-code-transcript.md",
  "themes-utilities.md",
  "tailwind-css-migration.md",
  "testing.md",
];
const MARKDOWN_FILES = ["index.md", ...GUIDE_FILES];
const APPROVED_REPOSITORY_LINKS = new Set(["../../../packages/sytui/STABILITY.md"]);

function isExternalLink(target) {
  return /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(target);
}

function isWithin(root, path) {
  const pathFromRoot = relative(root, path);
  return pathFromRoot === "" || (!pathFromRoot.startsWith("..") && !pathFromRoot.startsWith(sep));
}

function snippets(document) {
  return [...document.matchAll(/```(tsx|ts)\n([\s\S]*?)\n```/gu)].map(
    ([, language, source], index) => ({ language, source, index }),
  );
}

function withScratchDirectory(prefix, callback) {
  const scratch = mkdtempSync(resolve(REPOSITORY_ROOT, `.cache/${prefix}-`));
  try {
    return callback(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function recipeExtension(language) {
  return language === "tsx" ? "tsx" : "ts";
}

function compileCookbookRecipes(scratch) {
  for (const guideFile of MARKDOWN_FILES) {
    const document = readFileSync(resolve(GUIDE_ROOT, guideFile), "utf8");
    const guideSnippets = snippets(document);
    assert.ok(guideSnippets.length > 0, `${guideFile} has no TypeScript recipe`);
    guideSnippets.forEach(({ language, source, index }) => {
      const fixture = resolve(scratch, `${guideFile}-${index}.${recipeExtension(language)}`);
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
}

function assertCookbookLink(guideFile, target) {
  const path = (target ?? "").trim().split(/[?#]/u, 1)[0];
  if (path.length === 0 || isExternalLink(path)) return;
  const targetPath = resolve(dirname(resolve(GUIDE_ROOT, guideFile)), path);
  assert.ok(
    APPROVED_REPOSITORY_LINKS.has(path) || isWithin(SITE_ROOT, targetPath),
    `${guideFile} links outside docs/site: ${target}`,
  );
  assert.ok(
    APPROVED_REPOSITORY_LINKS.has(path) || existsSync(targetPath),
    `${guideFile} links to missing ${target}`,
  );
}

function assertCookbookLinks() {
  for (const guideFile of MARKDOWN_FILES) {
    const document = readFileSync(resolve(GUIDE_ROOT, guideFile), "utf8");
    for (const [, target] of document.matchAll(/\[[^\]]+\]\(([^)]+)\)/gu)) {
      assertCookbookLink(guideFile, target);
    }
  }
}

function executeFeaturedTestingRecipe(scratch) {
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
}

void test("compiles every cookbook TypeScript recipe against public packages", () =>
  withScratchDirectory("sytui-cookbook", compileCookbookRecipes));

void test("keeps cookbook links inside the rendered guide", assertCookbookLinks);

void test("executes the featured testing recipe", () =>
  withScratchDirectory("sytui-cookbook-run", executeFeaturedTestingRecipe));

function executeWebsiteChatRecipe(scratch) {
  const document = readFileSync(resolve(GUIDE_ROOT, "website-chat.md"), "utf8");
  const recipe = snippets(document)[0];
  assert.ok(recipe !== undefined, "website-chat.md has no layout recipe");
  const fixture = resolve(scratch, "website-chat-recipe.tsx");
  const tsconfig = resolve(scratch, "tsconfig.json");
  writeFileSync(
    tsconfig,
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        jsx: "react-jsx",
        jsxImportSource: "sytui",
      },
    }),
    "utf8",
  );
  writeFileSync(
    fixture,
    `${recipe.source}\n\nimport assert from "node:assert/strict";\nimport { createComponentTestRenderer } from "@sytui/testing";\n\nfor (const columns of [120, 80, 40, 20]) {\n  const renderer = createComponentTestRenderer(WebsiteChat({ columns }), {\n    actionPolicy: "allow-unmanaged",\n    viewport: { columns, rows: 24 },\n  });\n  try {\n    assert.equal(renderer.output.frame.columns, columns);\n    assert.equal(renderer.output.frame.rows, 24);\n    assert.equal(\n      renderer.output.accessibility.nodes.some((node) => node.name === "messages"),\n      true,\n    );\n    assert.equal(\n      renderer.output.accessibility.nodes.some((node) => node.name === "message composer"),\n      true,\n    );\n  } finally {\n    const disposed = renderer.dispose();\n    assert.equal(disposed.ok, true);\n  }\n}\n`,
    "utf8",
  );
  const result = spawnSync(process.execPath, [TSX_CLI, "--tsconfig", tsconfig, fixture], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `website chat render recipe failed:\n${result.stdout}${result.stderr}`,
  );
}

void test("renders the website chat recipe at supported terminal widths", () =>
  withScratchDirectory("sytui-website-chat-run", executeWebsiteChatRecipe));
