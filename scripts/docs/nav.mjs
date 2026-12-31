// Site navigation: the sidebar of the VitePress site and the sections of llms.txt. The component
// entries come from the showcase registry, so a new component needs no edit here.
const page = (title, path) => ({ text: title, link: path });

export function sidebar(componentGroups) {
  const components = {
    text: "Components",
    collapsed: true,
    items: [
      page("Overview", "components/index.md"),
      ...componentGroups.map(([group, docs]) => ({
        text: group,
        collapsed: true,
        items: docs.map((doc) => page(doc.name, `components/${doc.slug}.md`)),
      })),
    ],
  };
  return [
    {
      text: "Getting started",
      items: [
        page("Getting started", "getting-started.md"),
        page("Product guide", "guides/product-guide.md"),
        page("Three worked apps", "guides/worked-apps.md"),
        page("Size, width and words", "guides/sizing.md"),
        page("Slow links", "guides/slow-links.md"),
        page("Coming from Ink", "guides/from-ink.md"),
        page("Coming from the web", "guides/from-web.md"),
      ],
    },
    {
      text: "Concepts",
      items: [page("How SyTUI works", "concepts.md"), page("Architecture", "architecture.md")],
    },
    {
      text: "Components and API",
      items: [
        page("Public API", "guides/api.md"),
        page("Markdown, code and diffs", "guides/markdown.md"),
        page("Debugging", "guides/debugging.md"),
        page("Testing in CI", "guides/testing-ci.md"),
        page("Running programs", "guides/running-programs.md"),
        page("Updating from outside React", "guides/updating-from-outside.md"),
        page("Serve an app over SSH", "guides/serving-over-ssh.md"),
        components,
        page("Public names", "reference/exports.md"),
        page("Error codes", "reference/error-codes.md"),
        page("Support and stability", "reference/stability.md"),
      ],
    },
    {
      text: "Styling",
      items: [
        page("Tailwind classes", "guides/api.md#styling-with-tailwind-classes"),
        page("Themes", "guides/api.md#themes"),
        page("CSS you can write", "guides/css.md"),
        page("Tailwind support", "tailwind-support.md"),
        page("Limitations", "limitations.md"),
      ],
    },
    {
      text: "Terminal support",
      items: [
        page("Platforms and terminals", "platforms.md"),
        page("Environment variables", "reference/environment.md"),
        page("Threat model", "threat-model.md"),
      ],
    },
    { text: "Performance", items: [page("Performance", "performance.md")] },
    {
      text: "Contributing",
      items: [
        page("Development", "development.md"),
        page("Rust frontend", "development/rust-frontend.md"),
        page("Showcase", "development/showcase.md"),
        page("Native contract notes", "native-contract-notes.md"),
        page("Releasing", "release.md"),
      ],
    },
  ];
}

export function navPages(sections) {
  const pages = new Map();
  const visit = (group, items) => {
    for (const item of items) {
      if (item.items !== undefined) visit(group, item.items);
      if (item.link === undefined || item.link.includes("#")) continue;
      pages.set(item.link, { group, title: item.text, path: item.link });
    }
  };
  for (const section of sections) visit(section.text, section.items);
  return [...pages.values()];
}
