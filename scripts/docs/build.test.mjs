import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  brokenLinks,
  markdownUrl,
  navPages,
  rewriteLinks,
  siteMap,
  slug,
  stagePages,
  writeAgentFiles,
} from "./build.mjs";
import { checkErrorCodes, loadErrorCodes, scanErrorCodes } from "./error-codes.mjs";
import { loadNotes, scanEnvironment } from "./reference.mjs";

const map = siteMap(["architecture.md", "development.md", "getting-started.md", "guides/api.md"]);

void test("links between sources become site-relative; links out of the site become text", () => {
  const text =
    "[a](development.md#set-up) [p](../package.json) [x](https://x.dev)\n```\n[k](../k.md)\n```";
  assert.equal(
    rewriteLinks(text, "docs/getting-started.md", map),
    "[a](development.md#set-up) p [x](https://x.dev)\n```\n[k](../k.md)\n```",
  );
  assert.equal(
    rewriteLinks("[g](../getting-started.md)", "docs/guides/api.md", map),
    "[g](../getting-started.md)",
  );
});

void test("brokenLinks reports a missing page and a missing heading", () => {
  const pages = {
    "a.md": "# A\n[ok](b.md#hello-world) [no](c.md) [bad](b.md#nope) [self](#a)",
    "b.md": "## Hello `World`",
  };
  assert.deepEqual(brokenLinks(pages), [
    "a.md: c.md names no page",
    "a.md: b.md#nope names no heading",
  ]);
  assert.equal(slug("Hello `World`!"), "hello-world");
});

void test("the scans find reads and codes", () => {
  const files = {
    "src/a.ts":
      'env.SYTUI_LOG; environmentSet("TMUX"); const c = "SYTUI_X_FAILED"; // received: "it broke badly"',
    "src/b.rs": 'std::env::var("HOME")',
  };
  const found = scanEnvironment(Object.keys(files), (path) => files[path]);
  assert.deepEqual(
    [...found.keys()].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    ["HOME", "SYTUI_LOG", "TMUX"],
  );
  assert.deepEqual(
    scanErrorCodes(new Set(["SYTUI_LOG"]), ["src/a.ts"], (path) => files[path]),
    [
      {
        code: "SYTUI_X_FAILED",
        area: "X",
        file: "src/a.ts",
        message: "it broke badly",
        remedy: "",
      },
    ],
  );
});

void test("the error-code list is current and a code without cause and fix fails the check", () => {
  const notes = loadNotes();
  assert.deepEqual(checkErrorCodes(notes), []);
  const codes = loadErrorCodes();
  assert.match(checkErrorCodes(notes, codes.slice(1)).join("\n"), /out of date/u);
  const undocumented = { ...notes, errorExplanations: {} };
  assert.match(
    checkErrorCodes(undocumented).join("\n"),
    /SYTUI_NATIVE_LOAD_FAILED .* has no cause and fix/u,
  );
  const { SYTUI_ACCESSIBILITY_BRIDGE_CLOSED: _dropped, ...rest } = notes.errorExplanations;
  assert.match(
    checkErrorCodes({ ...notes, errorExplanations: rest }).join("\n"),
    /SYTUI_ACCESSIBILITY_BRIDGE_CLOSED .* has no cause and fix/u,
  );
});

void test("llms.txt lists every nav page once and every link resolves in the built site", async () => {
  const toml = readFileSync(new URL("../../zensical.toml", import.meta.url), "utf8");
  const site = mkdtempSync(join(tmpdir(), "llms-"));
  writeAgentFiles(site, toml, await stagePages());
  const text = readFileSync(join(site, "llms.txt"), "utf8");
  assert.match(text, /^# SyTUI\n\n> .+/u);
  const links = [...text.matchAll(/^- \[[^\]]+\]\(([^)]+)\): .+$/gmu)].map((m) => m[1]);
  for (const link of links) assert.ok(existsSync(join(site, link)), `${link} is missing`);
  const nav = navPages(toml);
  assert.ok(nav.length > 50);
  assert.equal(new Set(links).size, links.length);
  assert.equal(links.length, nav.length + 1);
  assert.ok(links.includes("skills/sytui/SKILL.md"));
  rmSync(site, { recursive: true, force: true });
});

void test("relative links inside every Markdown copy resolve in the built site", async () => {
  const toml = readFileSync(new URL("../../zensical.toml", import.meta.url), "utf8");
  const site = mkdtempSync(join(tmpdir(), "llms-"));
  const pages = await stagePages();
  writeAgentFiles(site, toml, pages);
  const paths = Object.keys(pages);
  assert.ok(paths.length > 50, "every site page is staged");
  let checked = 0;
  for (const path of paths) {
    const copy = markdownUrl(path);
    const text = readFileSync(join(site, copy), "utf8");
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/gu)) {
      if (/^([a-z]+:|\/|#)/u.test(target)) continue;
      const file = target.split("#")[0];
      if (!file.endsWith(".md")) continue;
      checked += 1;
      assert.ok(existsSync(join(site, dirname(copy), file)), `${copy} links to missing ${target}`);
    }
  }
  assert.ok(checked > 10, "the copies carry relative page links");
  rmSync(site, { recursive: true, force: true });
});
