import assert from "node:assert/strict";
import test from "node:test";
import { brokenLinks, rewriteLinks, siteMap, slug } from "./build.mjs";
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
