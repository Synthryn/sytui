#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const ZENSICAL_VERSION = "0.0.59";
const DOCS_TESTS = Object.freeze([
  "scripts/check/check-docs.test.mjs",
  "scripts/check/docs-cookbook.test.mjs",
  "scripts/legacy/tailwind-compatibility-docs.test.mjs",
  "docs/site-contract.test.mjs",
  "packages/sytui/test/docs-contract.test.mjs",
]);
const MARKDOWN_LINK = /!?(?:\[[^\]]*\])\(\s*(?:<([^>\n]*)>|([^\s)\n]+))/gu;
const FENCE = /^\s*(`{3,}|~{3,})/u;
const APPROVED_REPOSITORY_LINKS = new Set(["../../../packages/sytui/STABILITY.md"]);

function markdownFiles(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return markdownFiles(path);
      return entry.isFile() && entry.name.endsWith(".md") ? [path] : [];
    });
}

function lineNumber(source, index) {
  return source.slice(0, index).split("\n").length;
}

function isExternalLink(target) {
  return /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(target);
}

function localPath(target) {
  return target.split(/[?#]/u, 1)[0].trim();
}

function configuredPath(root, configFile, key, fallback) {
  const source = readFileSync(configFile, "utf8");
  const match = source.match(new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']`, "mu"));
  return resolve(root, match?.[1] ?? fallback);
}

function isWithin(root, path) {
  const relativePath = relative(root, path);
  return relativePath === "" || (relativePath !== ".." && !relativePath.startsWith(`..${sep}`));
}

/**
 * Finds missing repository-local markdown targets without contacting a server.
 * Zensical remains responsible for rendered-page and anchor validation.
 */
export function findBrokenLinks({ root = ROOT, docsDir } = {}) {
  const effectiveDocsDir =
    docsDir ?? configuredPath(root, join(root, "zensical.toml"), "docs_dir", "docs");
  return markdownFiles(effectiveDocsDir).flatMap((documentPath) => {
    const source = readFileSync(documentPath, "utf8");
    const broken = [];
    let fence;
    for (const [lineIndex, line] of source.split("\n").entries()) {
      const fenceMatch = line.match(FENCE);
      if (fenceMatch !== null) {
        if (fence === undefined) fence = fenceMatch[1]?.[0];
        else if (fenceMatch[1]?.[0] === fence) fence = undefined;
        continue;
      }
      if (fence !== undefined) continue;
      for (const match of line.matchAll(MARKDOWN_LINK)) {
        const target = (match[1] ?? match[2] ?? "").trim();
        if (target.length === 0 || target.startsWith("#") || isExternalLink(target)) continue;
        const path = resolve(documentPath, "..", localPath(target));
        if (
          !isWithin(effectiveDocsDir, path) &&
          !APPROVED_REPOSITORY_LINKS.has(localPath(target))
        ) {
          broken.push({
            document: relative(root, documentPath),
            line: lineIndex + 1,
            target,
          });
          continue;
        }
        if (existsSync(path)) continue;
        broken.push({
          document: relative(root, documentPath),
          line: lineIndex + 1,
          target,
        });
      }
    }
    return broken;
  });
}

export function findBrokenNav({
  root = ROOT,
  docsDir,
  configFile = join(root, "zensical.toml"),
} = {}) {
  const effectiveDocsDir = docsDir ?? configuredPath(root, configFile, "docs_dir", "docs");
  const source = readFileSync(configFile, "utf8");
  const entries = [...source.matchAll(/["']([^"'\r\n]+\.md(?:#[^"'\r\n]*)?)["']/gu)];
  if (entries.length === 0) {
    return [{ document: relative(root, configFile), line: 1, target: "<no markdown nav entries>" }];
  }
  return entries.flatMap((match) => {
    const target = match[1] ?? "";
    const path = resolve(effectiveDocsDir, localPath(target));
    if (isWithin(effectiveDocsDir, path) && existsSync(path) && !statSync(path).isDirectory())
      return [];
    return [
      {
        document: relative(root, configFile),
        line: lineNumber(source, match.index ?? 0),
        target,
      },
    ];
  });
}

function reportBroken(kind, entries) {
  if (entries.length === 0) return;
  process.stderr.write(`docs: ${kind} validation failed:\n`);
  for (const entry of entries) {
    process.stderr.write(`  ${entry.document}:${entry.line} -> ${entry.target}\n`);
  }
}

export function runDocsChecks({
  root = ROOT,
  environment = process.env,
  spawn = spawnSync,
  zensical = environment.ZENSICAL_BIN ?? environment.SYTUI_ZENSICAL ?? "zensical",
  skipPackageContract = false,
} = {}) {
  const configFile = join(root, "zensical.toml");
  const docsDir = configuredPath(root, configFile, "docs_dir", "docs");
  const siteDir = configuredPath(root, configFile, "site_dir", "site");
  const brokenLinks = findBrokenLinks({ root, docsDir });
  const brokenNav = findBrokenNav({ root, docsDir, configFile });
  reportBroken("internal link", brokenLinks);
  reportBroken("navigation", brokenNav);
  if (brokenLinks.length > 0 || brokenNav.length > 0) return 1;

  const env = { ...environment, SOURCE_DATE_EPOCH: environment.SOURCE_DATE_EPOCH ?? "0" };
  const version = spawn(zensical, ["--version"], {
    cwd: root,
    env,
    encoding: "utf8",
    shell: false,
  });
  if (version.error !== undefined) {
    process.stderr.write(`docs: unable to run ${zensical}: ${version.error.message}\n`);
    return 1;
  }
  const actualVersion = (version.stdout ?? "").trim();
  if (version.status !== 0 || actualVersion !== ZENSICAL_VERSION) {
    process.stderr.write(
      `docs: expected Zensical ${ZENSICAL_VERSION}, found ${actualVersion || "unavailable"}\n`,
    );
    return 1;
  }

  const build = spawn(zensical, ["build", "--clean", "--strict", "--config-file", configFile], {
    cwd: root,
    env,
    shell: false,
    stdio: "inherit",
  });
  if (build.error !== undefined) {
    process.stderr.write(`docs: Zensical build failed: ${build.error.message}\n`);
    return 1;
  }
  if (build.status !== 0) return build.status ?? 1;
  if (!existsSync(join(siteDir, "index.html"))) {
    process.stderr.write(
      `docs: Zensical build produced no ${relative(root, join(siteDir, "index.html"))}\n`,
    );
    return 1;
  }

  const contractTests = skipPackageContract
    ? DOCS_TESTS.filter((path) => path !== "packages/sytui/test/docs-contract.test.mjs")
    : DOCS_TESTS;
  const contract = spawn(process.execPath, ["--test", ...contractTests], {
    cwd: root,
    env,
    shell: false,
    stdio: "inherit",
  });
  if (contract.error !== undefined) {
    process.stderr.write(`docs: docs-contract test failed to start: ${contract.error.message}\n`);
    return 1;
  }
  return contract.status ?? 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--skip-package-contract")) {
    process.stderr.write("usage: check-docs.mjs [--skip-package-contract]\n");
    process.exitCode = 2;
  } else {
    process.exitCode = runDocsChecks({
      skipPackageContract: args[0] === "--skip-package-contract",
    });
  }
}
