import type { ComponentDoc } from "../shared/doc.ts";
import { Link } from "../link/link.ts";
import { Breadcrumb } from "./breadcrumb.ts";
import { Breadcrumbs } from "./breadcrumbs.ts";

// #region demo
const Demo = () => (
  <Breadcrumbs aria-label="Location" onAction={() => undefined}>
    <Breadcrumb id="home">
      <Link>Home</Link>
    </Breadcrumb>
    <Breadcrumb id="docs">
      <Link>Docs</Link>
    </Breadcrumb>
    <Breadcrumb id="tabs">
      <Link>Tabs</Link>
    </Breadcrumb>
  </Breadcrumbs>
);
// #endregion

// #region variant: From items with a custom separator
const FromItemsWithACustomSeparator = () => (
  <Breadcrumbs
    aria-label="Path"
    separator=">"
    items={[
      { id: "root", label: "Root" },
      { id: "src", label: "src" },
      { id: "main", label: "main.ts" },
    ]}
  >
    {(item) => (
      <Breadcrumb id={item.id}>
        <Link>{item.label}</Link>
      </Breadcrumb>
    )}
  </Breadcrumbs>
);
// #endregion

export default {
  name: "Breadcrumbs",
  slug: "breadcrumbs",
  group: "Navigation",
  description:
    "The trail of steps that leads to the current page. The last step is the current one; the links before it are Tab stops that run onAction.",
  Demo,
  variants: [
    {
      title: "From items with a custom separator",
      Demo: FromItemsWithACustomSeparator,
      source: `const FromItemsWithACustomSeparator = () => (
  <Breadcrumbs
    aria-label="Path"
    separator=">"
    items={[
      { id: "root", label: "Root" },
      { id: "src", label: "src" },
      { id: "main", label: "main.ts" },
    ]}
  >
    {(item) => (
      <Breadcrumb id={item.id}>
        <Link>{item.label}</Link>
      </Breadcrumb>
    )}
  </Breadcrumbs>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Disables every link of the trail.",
    },
    {
      name: "onAction",
      type: "(key: Key) => void",
      description: "Called with the key of the breadcrumb whose link was pressed.",
    },
    {
      name: "separator",
      type: "ReactNode",
      default: '"/"',
      description: "Shown between steps.",
    },
    {
      name: "items",
      type: "Iterable<T>",
      description: "The objects a function child turns into breadcrumbs.",
    },
    {
      name: "dependencies",
      type: "readonly unknown[]",
      description:
        "Values the function child reads besides the item; a change rebuilds every step.",
    },
    { name: "aria-label", type: "string", description: "Names the trail." },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the trail." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of an element describing the trail.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (item: T) => ReactNode",
      description: "Breadcrumb elements, or a function of each of `items`.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The trail's host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [
    { key: "Tab", action: "Moves to the next link of the trail (the current step has none)." },
    { key: "Enter", action: "Presses the focused link and runs onAction." },
  ],
  a11y: {
    role: "navigation",
    name: "aria-label or aria-labelledby",
    states: [],
    notes: [
      'The trail is a labelled `navigation` of `listitem` steps, each holding a `link`; the current step\'s link carries aria-current="page" and is disabled.',
      "A Link has no href: a terminal has nowhere to navigate, so onAction does the work.",
    ],
  },
  source: `const Demo = () => (
  <Breadcrumbs aria-label="Location" onAction={() => undefined}>
    <Breadcrumb id="home">
      <Link>Home</Link>
    </Breadcrumb>
    <Breadcrumb id="docs">
      <Link>Docs</Link>
    </Breadcrumb>
    <Breadcrumb id="tabs">
      <Link>Tabs</Link>
    </Breadcrumb>
  </Breadcrumbs>
);`,
} satisfies ComponentDoc;
