import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vitepress";
import { slug } from "../../scripts/docs/slug.mjs";
import { summary } from "../../scripts/docs/summary.mjs";

// The one place the public host is named: the sitemap and the link preview need absolute addresses.
const HOST = "https://synthryn.com";
const BASE = "/sytui/docs/";
const SOCIAL = `${HOST}${BASE}media/social.png`;

// The front matter's description, the home page's tagline, or the first sentence of the page.
// A generated page that is only a table is described by its title.
function describe({ relativePath, frontmatter, title }, srcDir) {
  const own = frontmatter.description ?? frontmatter.hero?.tagline;
  if (own !== undefined) return own;
  const first = summary(readFileSync(join(srcDir, relativePath), "utf8"))
    .replace(/^> /u, "")
    .replace(/[`*]/gu, "")
    .replaceAll("&lt;", "<");
  return first === "" ? `${title}: the SyTUI reference.` : first;
}

// A component page shows the picture `pnpm media` made of its example, under the title.
function componentPicture(md) {
  md.core.ruler.push("component-picture", (state) => {
    const name = /^components\/(?<slug>[^/]+)\.md$/u.exec(state.env.relativePath ?? "")?.groups
      .slug;
    const picture = `media/components/${name}.png`;
    if (name === undefined || !existsSync(new URL(`../../docs/public/${picture}`, import.meta.url)))
      return;
    const title = state.tokens.findIndex((token) => token.type === "heading_close");
    const image = new state.Token("html_block", "", 0);
    image.content = `<p><img src="/${picture}" alt="The ${name} example"></p>\n`;
    state.tokens.splice(title + 1, 0, image);
  });
}

export default defineConfig({
  title: "SyTUI",
  description: "Web-style terminal applications with React, Tailwind and a Rust engine.",
  lang: "en-US",
  base: BASE,
  srcDir: ".content",
  outDir: "dist/sytui/docs",
  // Inside node_modules so the repository scanners do not read prebundled dependencies.
  cacheDir: "node_modules/.cache/vitepress",
  cleanUrls: true,
  sitemap: { hostname: `${HOST}${BASE}` },
  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: `${BASE}logo.svg` }],
    ["meta", { property: "og:image", content: SOCIAL }],
    ["meta", { property: "og:image:width", content: "1200" }],
    ["meta", { property: "og:image:height", content: "630" }],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
  ],
  transformPageData(pageData, { siteConfig }) {
    const description = describe(pageData, siteConfig.srcDir);
    pageData.frontmatter.head ??= [];
    pageData.frontmatter.head.push(
      ["meta", { property: "og:title", content: pageData.title || "SyTUI" }],
      ["meta", { property: "og:description", content: description }],
    );
    return { description };
  },
  markdown: {
    anchor: { slugify: slug },
    headers: { slugify: slug },
    toc: { slugify: slug },
    // Inline code such as `style={{ ... }}` must not be read as a Vue interpolation.
    config(md) {
      componentPicture(md);
      const inline = md.renderer.rules.code_inline;
      md.renderer.rules.code_inline = (...args) => inline(...args).replace("<code", "<code v-pre");
    },
  },
  themeConfig: {
    logo: "/logo.svg",
    search: { provider: "local" },
    outline: [2, 3],
    nav: [
      { text: "Get started", link: "/getting-started" },
      { text: "Components", link: "/components/" },
      { text: "Synthryn", link: "https://synthryn.com/" },
    ],
    // Written by scripts/docs/build.mjs from scripts/docs/nav.mjs and the component registry.
    sidebar: JSON.parse(readFileSync(new URL("../.content/sidebar.json", import.meta.url), "utf8")),
    footer: { message: "MIT licensed.", copyright: "Synthryn Research" },
  },
});
