import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  brokenLinks,
  escapeTags,
  rewriteLinks,
  sidebarJson,
  siteMap,
  stageSite,
  writeAgentFiles,
} from "./build.mjs";
import { checkErrorCodes, loadErrorCodes, scanErrorCodes } from "./error-codes.mjs";
import { moduleExports } from "./exports.mjs";
import { navPages } from "./nav.mjs";
import { loadNotes, scanEnvironment, renderErrorCodes } from "./reference.mjs";
import { slug } from "./slug.mjs";

const map = siteMap(["architecture.md", "development.md", "getting-started.md", "guides/api.md"]);

void test("the export list follows re-exports and describes each name", () => {
  const sources = {
    "src/index.ts": 'export * from "./a.ts";\nexport { b as c, type Key } from "./b.ts";',
    "src/a.ts": "/** Adds. Slowly. */\nexport function a() {}",
    "src/b.ts": 'const b = 1;\nexport { b };\nexport type { Key } from "stately";',
  };
  assert.deepEqual(Object.fromEntries(moduleExports("src/index.ts", (path) => sources[path])), {
    a: { kind: "function", text: "Adds." },
    c: { kind: "value", text: "" },
    Key: { kind: "re-export", text: "From `stately`." },
  });
});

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

void test("every sidebar link is rooted, so pager and current-page marks match", () => {
  const sidebar = sidebarJson([{ text: "A", items: [{ text: "B", link: "guides/api.md#x" }] }]);
  assert.equal(JSON.parse(sidebar)[0].items[0].link, "/guides/api.md#x");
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

void test("a bare tag in prose is escaped; code, anchors and comments are not", () => {
  const kept = '`<a>` <a id="x"></a> <!-- c --> <https://x.dev>\n```\n<b>\n```';
  assert.equal(escapeTags(`SVG <mask> ${kept}`), `SVG &lt;mask> ${kept}`);
});

void test("the scans find environment reads and error codes", () => {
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

void test("an error message is taken only from a field or argument that states it", () => {
  const source = [
    '  SYTUI_A_KEYED: { expected: "a long expected value here", received: "keyed text" },',
    'fail({ code: "SYTUI_B_FIELD", operation: "compatibility.negotiate", expected: list });',
    'new ModeLeaseError("SYTUI_C_THROWN", "an expected value", "the received text", "fix it");',
    'publicFailure("SYTUI_D_OPERATION", "parse a key sequence", cause);',
    'emit("SYTUI_E_EMIT", "it can\'t decode");',
  ];
  const found = scanErrorCodes(new Set(), ["src/a.ts"], () => source.join("\n"));
  assert.deepEqual(
    found.map((entry) => entry.message),
    ["keyed text", undefined, "the received text", undefined, "it can't decode"],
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
    /SYTUI_APP_FAILURE .* has no cause and fix/u,
  );
  const { SYTUI_BOUNDARY_CYCLE: _dropped, ...rest } = notes.errorExplanations;
  assert.match(
    checkErrorCodes({ ...notes, errorExplanations: rest }).join("\n"),
    /SYTUI_BOUNDARY_CYCLE .* has no cause and fix/u,
  );
});

void test("every error code is on one page that the index links", () => {
  const codes = loadErrorCodes();
  const { "reference/error-codes.md": index, ...areas } = renderErrorCodes(
    codes,
    loadNotes().errorExplanations,
  );
  assert.notEqual(Object.keys(areas).length, 0);
  for (const path of Object.keys(areas))
    assert.ok(index.includes(`(${path.slice("reference/".length)})`), path);
  const listed = Object.values(areas)
    .join("\n")
    .match(/(?<=<a id=")[a-z0-9_]+(?="><\/a>)/gu);
  assert.deepEqual(listed.toSorted(), codes.map((entry) => entry.code.toLowerCase()).toSorted());
});

void test("llms.txt lists every nav page once and every link resolves in the built site", async (t) => {
  const { pages, sections } = await stageSite();
  const site = mkdtempSync(join(tmpdir(), "llms-"));
  t.after(() => rmSync(site, { recursive: true, force: true }));
  writeAgentFiles(site, sections, pages);
  const text = readFileSync(join(site, "llms.txt"), "utf8");
  assert.match(text, /^# SyTUI\n\n> .+/u);
  const links = [...text.matchAll(/^- \[[^\]]+\]\(([^)]+)\): .+$/gmu)].map((m) => m[1]);
  for (const link of links) assert.ok(existsSync(join(site, link)), `${link} is missing`);
  const nav = navPages(sections);
  assert.ok(nav.length > 50);
  assert.equal(new Set(links).size, links.length);
  assert.equal(links.length, nav.length + 1);
  assert.ok(links.includes("skills/sytui/SKILL.md"));
});

void test("the package layout puts the pages under docs/ and every llms.txt link resolves", async (t) => {
  const { pages, sections } = await stageSite();
  const root = mkdtempSync(join(tmpdir(), "llms-package-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeAgentFiles(root, sections, pages, "docs/");
  const text = readFileSync(join(root, "llms.txt"), "utf8");
  const links = [...text.matchAll(/^- \[[^\]]+\]\(([^)]+)\): /gmu)].map((m) => m[1]);
  assert.ok(links.includes("docs/getting-started.md"));
  for (const link of links) assert.ok(existsSync(join(root, link)), `${link} is missing`);
});
