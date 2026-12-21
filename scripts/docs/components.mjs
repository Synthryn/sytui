// Component API pages, generated from the component doc modules (`*.doc.tsx`, collected by
// `showcase/src/docs/docs-registry.ts`), the same source the showcase renders.
//
// The pages exist only at docs-build time (staged by build.mjs): demo sources contain glyphs and
// committed Markdown is ASCII. The registry is bundled from source in memory, so no build step is
// needed.
import { build } from "esbuild";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
/** Loads `COMPONENT_DOCS` and `GROUP_ORDER` by bundling the showcase registry from source; `@synthryn/sytui` resolves to the workspace source. */
export async function loadRegistry() {
  // Written beside sytui so the externalized imports resolve through its pnpm node_modules.
  const outfile = join(ROOT, "packages/sytui/node_modules/.cache/docs-registry.mjs");
  const source = (name) => join(ROOT, "packages/sytui/src", name);
  await build({
    absWorkingDir: ROOT,
    entryPoints: ["showcase/src/docs/docs-registry.ts"],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    alias: {
      "@synthryn/sytui": source("index.ts"),
      "@synthryn/sytui/jsx-runtime": source("jsx-runtime.ts"),
    },
    tsconfig: "showcase/tsconfig.json",
    logLevel: "error",
  });
  const registry = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
  rmSync(outfile);
  return { docs: registry.COMPONENT_DOCS, groups: registry.GROUP_ORDER };
}

const cell = (text) => text.replaceAll("|", "\\|").replaceAll("\n", " ");
const code = (text) => `\`${text.replaceAll("`", "'")}\``;

function table(header, rows) {
  if (rows.length === 0) return "";
  const lines = [`| ${header.join(" | ")} |`, `| ${header.map(() => "---").join(" | ")} |`];
  for (const row of rows) lines.push(`| ${row.map(cell).join(" | ")} |`);
  return `${lines.join("\n")}\n\n`;
}

const fence = (source) => `\`\`\`tsx\n${source}\n\`\`\`\n\n`;

/** The sections of one doc module; `level` is the heading depth of its sections. */
function sections(doc, level) {
  const h = (title) => `${"#".repeat(level)} ${title}\n\n`;
  let out = `${doc.description}\n\n${h("Example")}${fence(doc.source)}`;
  for (const variant of doc.variants ?? [])
    out += `${"#".repeat(level + 1)} ${variant.title}\n\n${variant.source === undefined ? "" : fence(variant.source)}`;
  out += doc.props.length === 0 ? "" : h("Props");
  out += table(
    ["Prop", "Type", "Default", "Description"],
    doc.props.map((p) => [
      code(p.name),
      code(p.type),
      p.default ? code(p.default) : "",
      p.description,
    ]),
  );
  out += doc.renderProps.length === 0 ? "" : h("Render props");
  out += table(
    ["Name", "Type", "Description"],
    doc.renderProps.map((p) => [code(p.name), code(p.type), p.description]),
  );
  out += doc.dataAttributes.length === 0 ? "" : h("Data attributes");
  out += table(
    ["Attribute", "Description"],
    doc.dataAttributes.map((a) => [code(a.name), a.description]),
  );
  out += doc.keys.length === 0 ? "" : h("Keyboard");
  out += table(
    ["Key", "Action"],
    doc.keys.map((k) => [k.key, k.action]),
  );
  const { role, name, states, notes } = doc.a11y;
  out += h("Accessibility");
  out += `- Role: ${role}\n- Accessible name: ${name}\n`;
  if (states.length > 0) out += `- States: ${states.join(", ")}\n`;
  for (const note of notes) out += `- ${note}\n`;
  return `${out}\n`;
}

/** Markdown of one component page, parts as sections of it. */
export function renderPage(doc) {
  const parts = doc.parts ?? [];
  let out = `# ${doc.name}\n\n<!-- Generated from ${doc.slug}.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->\n\n`;
  out += `Group: ${doc.group}. To see it live, run \`pnpm run showcase\` and open **${doc.name}**.\n\n`;
  out += sections(doc, 2);
  if (parts.length > 0) {
    out += `## Anatomy\n\n${parts.map((p) => `- ${code(p.name)}: ${p.description}`).join("\n")}\n\n`;
    for (const part of parts) out += `## ${part.name}\n\n${sections(part, 3)}`;
  }
  return `${out.trimEnd()}\n`;
}

function renderIndex(docs, groups) {
  let out =
    "# Components\n\nOne page per component: description, example source, props and accessibility. ";
  out +=
    "Pages are generated from the component doc modules; the showcase (`pnpm run showcase`) shows each component live.\n\n";
  for (const group of groups) {
    const members = docs.filter((doc) => doc.group === group);
    if (members.length === 0) continue;
    out += `## ${group}\n\n`;
    for (const doc of members)
      out += `- [${doc.name}](${doc.slug}.md): ${doc.description.split(". ")[0].replace(/\.$/u, "")}.\n`;
    out += "\n";
  }
  return `${out.trimEnd()}\n`;
}

/** `{ "components/<name>.md": markdown }` for the whole component set. */
export function renderPages(docs, groups) {
  const pages = { "components/index.md": renderIndex(docs, groups) };
  for (const doc of docs) pages[`components/${doc.slug}.md`] = renderPage(doc);
  return pages;
}
