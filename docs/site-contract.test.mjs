import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import test from "node:test";

const ROOT = resolve(import.meta.dirname);
const SITE = resolve(ROOT, "site");
const ZENSICAL = resolve(ROOT, "../zensical.toml");
const PUBLISHED_HOME = resolve(ROOT, "../site/index.html");
const REQUIRED = [
  "concepts/index.md",
  "concepts/terminal-model.md",
  "concepts/lifecycle.md",
  "support/index.md",
  "support/troubleshooting.md",
];

function markdownFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? markdownFiles(path) : entry.name.endsWith(".md") ? [path] : [];
  });
}

function isWithin(root, path) {
  const relativePath = relative(root, path);
  return relativePath === "" || (relativePath !== ".." && !relativePath.startsWith(`..${sep}`));
}

void test("ships the concepts and support pages", () => {
  for (const relativePath of REQUIRED) {
    assert.equal(existsSync(resolve(SITE, relativePath)), true, relativePath);
  }
});

void test("keeps site-relative Markdown links resolvable", () => {
  const markdownLink = /\[[^\]]+\]\(([^)]+)\)/gu;
  const broken = markdownFiles(SITE).flatMap((documentPath) => {
    const source = readFileSync(documentPath, "utf8");
    return [...source.matchAll(markdownLink)].flatMap((match) => {
      const target = match[1]?.trim();
      if (target === undefined || target.length === 0) return [];
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(target)) return [];
      const localTarget = target.split(/[?#]/u, 1)[0];
      if (localTarget.length === 0) return [];
      const targetPath = resolve(dirname(documentPath), localTarget);
      return isWithin(SITE, targetPath) && existsSync(targetPath)
        ? []
        : [`${documentPath} -> ${target}`];
    });
  });
  assert.deepEqual(broken, []);
});

void test("keeps concepts and support pages reachable from navigation", () => {
  const source = readFileSync(ZENSICAL, "utf8");
  for (const relativePath of REQUIRED) {
    assert.match(source, new RegExp(`(?:["'])${relativePath.replaceAll("/", "\\/")}(?:["'])`, "u"));
  }
});

void test("links the canonical support matrix from one status page", () => {
  const source = readFileSync(resolve(SITE, "support/index.md"), "utf8");
  const target = "../reference/stability.md";
  assert.equal(source.split(target).length - 1, 1);
  assert.match(source, /private incubation alpha/u);
  assert.match(source, /0\.0\.0` and `private: true/u);
});

void test("publishes the configured stylesheet and navigation order", () => {
  const source = readFileSync(PUBLISHED_HOME, "utf8");
  assert.match(source, /<link rel="stylesheet" href="\.\/assets\/stylesheets\/extra\.css">/u);

  const tabs = source.match(/<nav class="md-tabs"[\s\S]*?<\/nav>/u)?.[0];
  assert.ok(tabs, "published home page is missing configured tabs");
  const labels = [...tabs.matchAll(/<a\b[^>]*class="md-tabs__link"[^>]*>([\s\S]*?)<\/a>/gu)].map(
    (match) =>
      (match[1] ?? "")
        .replace(/<[^>]+>/gu, " ")
        .replace(/\s+/gu, " ")
        .trim(),
  );
  assert.deepEqual(labels, [
    "Home",
    "Getting started",
    "Concepts",
    "Guides",
    "Reference",
    "Support",
  ]);
});
