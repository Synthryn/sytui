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
