import { readFileSync } from "node:fs";
import { defineConfig } from "vitepress";
import { slug } from "../../scripts/docs/slug.mjs";

const BASE = "/sytui/docs/";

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
  appearance: "force-dark",
  head: [["link", { rel: "icon", type: "image/svg+xml", href: `${BASE}logo.svg` }]],
  markdown: {
    anchor: { slugify: slug },
    headers: { slugify: slug },
    toc: { slugify: slug },
    // Inline code such as `style={{ ... }}` must not be read as a Vue interpolation.
    config(md) {
      const inline = md.renderer.rules.code_inline;
      md.renderer.rules.code_inline = (...args) => inline(...args).replace("<code", "<code v-pre");
    },
  },
  themeConfig: {
    logoLink: { link: "https://synthryn.com/sytui", target: "_self" },
    search: { provider: "local" },
    outline: [2, 3],
    nav: [{ text: "GitHub", link: "https://github.com/Synthryn/sytui", noIcon: true }],
    // Written by scripts/docs/build.mjs from scripts/docs/nav.mjs and the component registry.
    sidebar: JSON.parse(readFileSync(new URL("../.content/sidebar.json", import.meta.url), "utf8")),
    footer: { message: "MIT licensed.", copyright: "Synthryn Research" },
  },
});
