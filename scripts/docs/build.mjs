// Builds the VitePress site in web/: stages every doc source (with the generated component and
// reference pages) into web/.content, checks every relative link and heading anchor, then runs
// `vitepress build`, which also fails on a dead link. `--dev` serves it and restages on edits.
// The site tooling is its own package: `pnpm --dir web install`.
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadRegistry, renderPages } from "./components.mjs";
import { loadErrorCodes } from "./error-codes.mjs";
import { navPages, sidebar } from "./nav.mjs";
import { environmentTable, loadNotes, renderEnvironment, renderErrorCodes } from "./reference.mjs";
import { slug } from "./slug.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const STAGE = join(ROOT, "web/.content");
const SITE = join(ROOT, "web/dist/sytui/docs");
const VITEPRESS = join(ROOT, "web/node_modules/.bin/vitepress");
// Kept in the repository for contributors; it describes the CI hosts, so the public site omits it.
const UNPUBLISHED = new Set(["ci-runner-notes.md"]);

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

// Code spans, comments, anchors and autolinks stay; the site renderer would read any other `<`
// in prose (`SVG <mask> elements`) as an unclosed HTML tag.
const MARKUP = /(`+[^`]*`+|<!--|<\/?a\b[^>]*>|<https?:[^>]*>)|</gu;

export function escapeTags(markdown) {
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*```/u.test(line)) fenced = !fenced;
      return fenced ? line : line.replace(MARKUP, (_, kept) => kept ?? "&lt;");
    })
    .join("\n");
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
  return readdirSync(join(ROOT, "docs"), { recursive: true }).filter(
    (name) => name.endsWith(".md") && !UNPUBLISHED.has(name),
  );
}

const SKILL = "skills/sytui/SKILL.md";

const withoutFrontmatter = (markdown) => markdown.replace(/^---\n[\s\S]*?\n---\n/u, "");

/** First sentence of a page's first prose paragraph. */
export function summary(markdown) {
  for (const block of withoutFrontmatter(markdown).split(/\n{2,}/u)) {
    const text = block.trim();
    if (/^(#|<!--|```|\||- |Group: |Generated )/u.test(text)) continue;
    const plain = text.replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1").replace(/\s+/gu, " ");
    return /^.*?[.!?](?= |$)/u.exec(plain)?.[0] ?? plain;
  }
  return "";
}

const INTRO = `# SyTUI

> SyTUI is a graphical terminal UI framework: React 19 components styled with Tailwind v4 classes, rendered by a Rust engine over Kitty graphics with a terminal-cell fallback.

- Install with \`npm i @synthryn/sytui react\`; set \`jsx\` to \`react-jsx\` and \`jsxImportSource\` to \`@synthryn/sytui\` in tsconfig.json.
- Start an app with \`await run(<App />).waitUntilExit()\`, importing \`run\` and components from \`@synthryn/sytui\`.
- On the Kitty route text is proportional (sans) and \`font-mono\` keeps text on the cell grid; the cell route has one font and one size, so text sizes and font families have no effect there.
- Style every part with \`className\`; the showcase (\`pnpm run showcase\`) shows every component live.
`;

/** The llms.txt index of the site (https://llmstxt.org); links are relative to the site root. */
export function llmsTxt(sections, pages) {
  const nav = navPages(sections);
  const line = ({ title, path }) => `- [${title}](${path}): ${summary(pages[path] ?? "") || title}`;
  const components = nav.filter((page) => page.path.startsWith("components/"));
  const docs = nav.filter(
    (page) => !page.path.startsWith("components/") && page.group !== "Contributing",
  );
  const skillMd = readFileSync(join(ROOT, SKILL), "utf8");
  const skill = `- [SyTUI agent skill](${SKILL}): ${summary(skillMd)}`;
  const section = (name, list, extra = []) =>
    `## ${name}\n\n${[...list.map(line), ...extra].join("\n")}\n`;
  return `${INTRO}\n${[
    section("Docs", docs, [skill]),
    section("Components", components),
    section(
      "Optional",
      nav.filter((page) => page.group === "Contributing"),
    ),
  ].join("\n")}`;
}

/** Writes llms.txt, the skill and a Markdown copy of every page next to its HTML into a built site. */
export function writeAgentFiles(siteDir, sections, pages) {
  const put = (path, text) => {
    mkdirSync(dirname(join(siteDir, path)), { recursive: true });
    writeFileSync(join(siteDir, path), text);
  };
  for (const [path, text] of Object.entries(pages)) put(path, text);
  put(SKILL, readFileSync(join(ROOT, SKILL), "utf8"));
  put("llms.txt", llmsTxt(sections, pages));
}

/** `{ pages, sections }`: every page of the site by path, and its sidebar. */
export async function stageSite() {
  const map = siteMap(listDocs());
  const pages = {};
  for (const [source, site] of map)
    pages[site] = rewriteLinks(readFileSync(join(ROOT, source), "utf8"), source, map);
  const notes = loadNotes();
  const codes = loadErrorCodes();
  const { docs, groups } = await loadRegistry();
  Object.assign(pages, renderPages(docs, groups));
  pages["reference/environment.md"] = renderEnvironment(environmentTable(notes));
  pages["reference/error-codes.md"] = renderErrorCodes(codes, notes.errorExplanations);
  const members = groups
    .map((group) => [group, docs.filter((doc) => doc.group === group)])
    .filter(([, list]) => list.length > 0);
  return { pages, sections: sidebar(members) };
}

/** Writes the staged site to web/.content, after checking its links. */
async function writeStage() {
  const staged = await stageSite();
  const problems = brokenLinks(staged.pages);
  if (problems.length > 0) throw new Error(`broken documentation links:\n${problems.join("\n")}`);
  // Overwrites in place: a running dev server keeps watching the same directory.
  for (const [site, text] of Object.entries(staged.pages)) {
    mkdirSync(dirname(join(STAGE, site)), { recursive: true });
    writeFileSync(join(STAGE, site), escapeTags(text));
  }
  writeFileSync(join(STAGE, "sidebar.json"), JSON.stringify(staged.sections));
  for (const directory of ["web/public", "docs/public"])
    if (existsSync(join(ROOT, directory)))
      cpSync(join(ROOT, directory), join(STAGE, "public"), { recursive: true });
  return staged;
}

function dev() {
  const server = spawn(VITEPRESS, ["dev", "web"], { cwd: ROOT, stdio: "inherit" });
  let queued = Promise.resolve();
  let pending;
  const watcher = watch(join(ROOT, "docs"), { recursive: true }, () => {
    clearTimeout(pending);
    pending = setTimeout(() => {
      queued = queued.then(writeStage).catch((error) => console.error(error.message));
    }, 100);
  });
  server.on("exit", (code) => {
    watcher.close();
    process.exitCode = code ?? 1;
  });
}

async function main(mode) {
  if (!existsSync(VITEPRESS)) {
    console.error("the site tooling is not installed; run `pnpm --dir web install`");
    process.exit(1);
  }
  rmSync(STAGE, { recursive: true, force: true });
  const { pages, sections } = await writeStage();
  if (mode === "--dev") return dev();
  const build = spawnSync(VITEPRESS, ["build", "web"], { cwd: ROOT, stdio: "inherit" });
  if (build.status === 0) writeAgentFiles(SITE, sections, pages);
  process.exit(build.status ?? 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.argv[2]);
