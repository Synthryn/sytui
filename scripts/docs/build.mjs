// Builds the documentation site: stages every doc source into dist/docs-site/docs, renders the
// generated reference pages, checks every relative link and heading anchor, then runs
// `zensical build --strict` (install Zensical with `uv tool install zensical`).
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { componentPages } from "./components.mjs";
import { environmentTable, loadNotes, renderEnvironment, renderErrorCodes } from "./reference.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const STAGE = "dist/docs-site/docs";

/** Repo-relative source of each page that is not `docs/<name>` itself, keyed by site path. */
const PACKAGE_PAGES = Object.freeze({
  "getting-started.md": "packages/sytui/docs/quickstart.md",
  "guides/product-guide.md": "packages/sytui/docs/product-guide.md",
  "guides/api.md": "packages/sytui/docs/api.md",
  "guides/migration-guide.md": "packages/sytui/docs/migration-guide.md",
});

/** Site path of each repo-relative Markdown source. */
export function siteMap(docsFiles) {
  const map = new Map(docsFiles.map((name) => [`docs/${name}`, name]));
  for (const [site, source] of Object.entries(PACKAGE_PAGES)) map.set(source, site);
  return map;
}

const LINK = /(?<!!)\[([^\]]*)\]\(([^)\s]+)\)/gu;

/** Rewrites relative links of one source to site paths; a link to a file outside the site becomes its text. */
export function rewriteLinks(markdown, source, map) {
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*```/u.test(line)) fenced = !fenced;
      if (fenced) return line;
      return line.replace(LINK, (whole, text, target) => {
        if (/^(?:[a-z][a-z0-9+.-]*:|#)/iu.test(target)) return whole;
        const [path, anchor] = target.split("#");
        const resolved = posix.normalize(posix.join(posix.dirname(source), path));
        const site = map.get(resolved);
        if (site === undefined) return text;
        const own = map.get(source);
        const relative = posix.relative(posix.dirname(own), site);
        return `[${text}](${relative}${anchor === undefined ? "" : `#${anchor}`})`;
      });
    })
    .join("\n");
}

export function slug(heading) {
  return heading
    .replace(/`/gu, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\s-]/gu, "")
    .trim()
    .replace(/[\s-]+/gu, "-");
}

function anchorsOf(markdown) {
  const anchors = new Set();
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*```/u.test(line)) fenced = !fenced;
    if (fenced) continue;
    const heading = /^#{1,6}\s+(.*?)\s*#*$/u.exec(line);
    if (heading !== null) anchors.add(slug(heading[1]));
    for (const id of line.matchAll(/<a id="([^"]+)">/gu)) anchors.add(id[1]);
  }
  return anchors;
}

/** Broken relative links and anchors in a `{sitePath: markdown}` page set. */
export function brokenLinks(pages) {
  const anchors = new Map(Object.entries(pages).map(([page, text]) => [page, anchorsOf(text)]));
  const problems = [];
  for (const [page, text] of Object.entries(pages)) {
    let fenced = false;
    for (const line of text.split("\n")) {
      if (/^\s*```/u.test(line)) fenced = !fenced;
      if (fenced) continue;
      for (const [, , target] of line.matchAll(LINK)) {
        if (/^[a-z][a-z0-9+.-]*:/iu.test(target)) continue;
        const [path, anchor] = target.split("#");
        const destination =
          path === "" ? page : posix.normalize(posix.join(posix.dirname(page), path));
        const known = anchors.get(destination);
        if (known === undefined) problems.push(`${page}: ${target} names no page`);
        else if (anchor !== undefined && !known.has(anchor))
          problems.push(`${page}: ${target} names no heading`);
      }
    }
  }
  return problems;
}

function listDocs() {
  return readdirSync(join(ROOT, "docs")).filter((name) => name.endsWith(".md"));
}

async function stagePages() {
  const map = siteMap(listDocs());
  const pages = {};
  for (const [source, site] of map)
    pages[site] = rewriteLinks(readFileSync(join(ROOT, source), "utf8"), source, map);
  const notes = loadNotes();
  const codes = JSON.parse(readFileSync(join(ROOT, "docs/reference/error-codes.json"), "utf8"));
  Object.assign(pages, await componentPages());
  pages["reference/environment.md"] = renderEnvironment(environmentTable(notes));
  pages["reference/error-codes.md"] = renderErrorCodes(codes, notes.errorExplanations);
  return pages;
}

async function main() {
  const pages = await stagePages();
  const problems = brokenLinks(pages);
  if (problems.length > 0) {
    console.error(`broken documentation links:\n${problems.join("\n")}`);
    process.exit(1);
  }
  rmSync(join(ROOT, "dist/docs-site"), { recursive: true, force: true });
  for (const [site, text] of Object.entries(pages)) {
    const target = join(ROOT, STAGE, site);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  const build = spawnSync("zensical", ["build", "--clean", "--strict"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (build.error !== undefined) {
    console.error(
      "zensical is not installed; run `uv tool install zensical` (or `pipx install zensical`)",
    );
    process.exit(1);
  }
  process.exit(build.status ?? 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
