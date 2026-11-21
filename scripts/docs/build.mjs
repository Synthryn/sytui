// Builds the documentation site: stages every doc source into dist/docs-site/docs, renders the
// generated reference pages, checks every relative link and heading anchor, then runs
// `zensical build --strict` (install Zensical with `uv tool install zensical`).
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { componentPages } from "./components.mjs";
import { loadErrorCodes } from "./error-codes.mjs";
import { environmentTable, loadNotes, renderEnvironment, renderErrorCodes } from "./reference.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const STAGE = "dist/docs-site/docs";

/** Site path of each repo-relative Markdown source: `docs/<path>` stages as `<path>`. */
export function siteMap(docsFiles) {
  return new Map(docsFiles.map((name) => [`docs/${name}`, name]));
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
  return readdirSync(join(ROOT, "docs"), { recursive: true }).filter((name) =>
    name.endsWith(".md"),
  );
}

const SKILL = "skills/sytui/SKILL.md";

/** Nav of zensical.toml as `{ group, title, path }` in order; `group` is the top-level section ("" for a top-level page). */
export function navPages(toml) {
  const nav = toml.slice(toml.indexOf("nav = ["));
  let group = "";
  const pages = [];
  for (const line of nav.split("\n")) {
    const top = /^ {2}\{ "([^"]+)" = (\[|"([^"]+\.md)")/u.exec(line);
    if (top !== null) group = top[3] === undefined ? top[1] : "";
    const entry = /\{ "([^"]+)" = "([^"]+\.md)"/u.exec(line);
    if (entry !== null) pages.push({ group, title: entry[1], path: entry[2] });
  }
  return pages;
}

/** URL of a page's Markdown copy: Zensical serves `x.md` at `x/`, and `index.md` at its own directory. */
export const markdownUrl = (path) =>
  path.endsWith("index.md") ? path : `${path.replace(/\.md$/u, "")}/index.md`;

/** First sentence of a page's first prose paragraph. */
export function summary(markdown) {
  for (const block of markdown.split(/\n{2,}/u)) {
    const text = block.trim();
    if (/^(#|<!--|```|\||- |Group: |Generated )/u.test(text)) continue;
    const plain = text.replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1").replace(/\s+/gu, " ");
    return /^.*?[.!?](?= |$)/u.exec(plain)?.[0] ?? plain;
  }
  return "";
}

const INTRO = `# SyTUI

> SyTUI is a graphical terminal UI framework: React 19 components styled with Tailwind v4 classes, rendered by a Rust engine over Kitty graphics with a terminal-cell fallback.

- Install the private \`sytui\` alpha package and \`react\` (see Getting started); set \`jsx\` to \`react-jsx\` and \`jsxImportSource\` to \`sytui\` in tsconfig.json.
- Start an app with \`await run(<App />).waitUntilExit()\`, importing \`run\` and components from \`sytui\`.
- On the Kitty route text is proportional (sans) and \`font-mono\` keeps text on the cell grid; the cell route has one font and one size, so text sizes and font families have no effect there.
- Style every part with \`className\`; the showcase (\`pnpm run showcase\`) shows every component live.
`;

/** The llms.txt index of the site (https://llmstxt.org); links are relative to the site root. */
export function llmsTxt(toml, pages) {
  const nav = navPages(toml);
  const line = ({ title, path }) =>
    `- [${title}](${markdownUrl(path)}): ${summary(pages[path] ?? "") || title}`;
  const components = nav.filter((page) => page.group === "Components");
  const docs = nav.filter((page) => page.group !== "Components" && page.group !== "Development");
  const skillMd = readFileSync(join(ROOT, SKILL), "utf8");
  const skill = `- [SyTUI agent skill](${SKILL}): ${summary(skillMd.replace(/^---[\s\S]*?---\n/u, ""))}`;
  const section = (name, list, extra = []) =>
    `## ${name}\n\n${[...list.map(line), ...extra].join("\n")}\n`;
  return `${INTRO}\n${[
    section("Docs", docs, [skill]),
    section("Components", components),
    section(
      "Optional",
      nav.filter((page) => page.group === "Development"),
    ),
  ].join("\n")}`;
}

/**
 * A page's Markdown with its relative links re-aimed from the copy's location: `x.md` is copied to
 * `x/index.md`, one directory deeper, and a link to another page points at that page's copy.
 */
export function copyLinks(path, markdown) {
  const from = posix.dirname(path);
  const to = posix.dirname(markdownUrl(path));
  return markdown.replace(/\]\(([^)\s]+)\)/gu, (whole, target) => {
    if (/^([a-z]+:|\/|#)/u.test(target)) return whole;
    const [file, anchor] = target.split("#", 2);
    const resolved = posix.normalize(posix.join(from, file));
    const aimed = resolved.endsWith(".md") ? markdownUrl(resolved) : resolved;
    const relative = posix.relative(to, aimed) || posix.basename(aimed);
    return `](${relative}${anchor === undefined ? "" : `#${anchor}`})`;
  });
}

/** Writes llms.txt, the skill and a Markdown copy of every page next to its HTML into a built site. */
export function writeAgentFiles(siteDir, toml, pages) {
  const put = (path, text) => {
    mkdirSync(dirname(join(siteDir, path)), { recursive: true });
    writeFileSync(join(siteDir, path), text);
  };
  for (const [path, text] of Object.entries(pages)) put(markdownUrl(path), copyLinks(path, text));
  put(SKILL, readFileSync(join(ROOT, SKILL), "utf8"));
  put("llms.txt", llmsTxt(toml, pages));
}

export async function stagePages() {
  const map = siteMap(listDocs());
  const pages = {};
  for (const [source, site] of map)
    pages[site] = rewriteLinks(readFileSync(join(ROOT, source), "utf8"), source, map);
  const notes = loadNotes();
  const codes = loadErrorCodes();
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
  if (build.status === 0)
    writeAgentFiles(
      join(ROOT, "dist/docs-site/site"),
      readFileSync(join(ROOT, "zensical.toml"), "utf8"),
      pages,
    );
  process.exit(build.status ?? 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
