// Site navigation: the sidebar of the VitePress site and the sections of llms.txt. The component
// entries come from the showcase registry, so a new component needs no edit here.
const page = (title, path) => ({ text: title, link: path });

/** `componentGroups` is the registry as `[group, docs[]]` pairs, empty groups removed. */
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
        page("Migration guide", "guides/migration-guide.md"),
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
        components,
        page("Error codes", "reference/error-codes.md"),
        page("Support and stability", "reference/stability.md"),
      ],
    },
    {
      text: "Styling",
      items: [
        page("Tailwind classes", "guides/api.md#styling-with-tailwind-classes"),
        page("Themes", "guides/api.md#themes"),
        page("Tailwind support", "tailwind-support.md"),
        page("Limitations", "limitations.md"),
      ],
    },
    {
      text: "Terminal support",
      items: [
        page("Platforms and terminals", "platforms.md"),
        page("Environment variables", "reference/environment.md"),
      ],
    },
    { text: "Performance", items: [page("Performance", "performance.md")] },
    {
      text: "Contributing",
      items: [
        page("Development", "development.md"),
        page("Repository scripts", "development/scripts.md"),
        page("Rust frontend", "development/rust-frontend.md"),
        page("Showcase", "development/showcase.md"),
        page("Native contract notes", "native-contract-notes.md"),
        page("Releasing", "release.md"),
      ],
    },
  ];
}

/** Every page of the sidebar once, as `{ group, title, path }` in order. */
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
