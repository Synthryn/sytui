import type { ComponentDoc } from "../shared/doc.ts";
import { axesOf, REST } from "../shared/axes.ts";
import { Pagination } from "@synthryn/sytui";

// #region demo
const Demo = () => <Pagination pageCount={20} defaultPage={6} />;
// #endregion

// #region variant: Short, small, large and disabled
const Short = () => (
  <div className="flex flex-col items-start gap-4">
    <Pagination aria-label="Results" pageCount={5} size="small" />
    <Pagination aria-label="Library" pageCount={5} size="large" />
    <Pagination aria-label="Archive" pageCount={5} size="small" isDisabled />
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "Pagination",
  slug: "pagination",
  group: "Navigation",
  description:
    "Previous, page and next links for a list split into pages, with an ellipsis for the pages left out. The current page's link carries aria-current.",
  Demo,
  stage: "fill",
  axes: axesOf({
    states: [
      REST,
      { id: "isDisabled", label: "Disabled", kind: "prop", props: { isDisabled: true } },
    ],
    sizes: [
      { id: "small", label: "Small" },
      { id: "default", label: "Default" },
      { id: "large", label: "Large" },
    ],
    cell: 56,
    draw: (_row, size, props) => (
      <Pagination
        {...props}
        size={size === "small" ? "small" : size === "large" ? "large" : "default"}
        pageCount={3}
      />
    ),
    code: (_row, size) => `<Pagination size="${size}" pageCount={3} />`,
  }),
  variants: [
    {
      title: "Short, small, large and disabled",
      Demo: Short,
      source: `const Short = () => (
  <div className="flex flex-col items-start gap-4">
    <Pagination aria-label="Results" pageCount={5} size="small" />
    <Pagination aria-label="Library" pageCount={5} size="large" />
    <Pagination aria-label="Archive" pageCount={5} size="small" isDisabled />
  </div>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    { name: "pageCount", type: "number", description: "How many pages there are." },
    { name: "page", type: "number", description: "The current page, counted from 1." },
    { name: "defaultPage", type: "number", default: "1", description: "The initial page." },
    {
      name: "onPageChange",
      type: "(page: number) => void",
      description: "Called with the page a link asks for.",
    },
    {
      name: "siblingCount",
      type: "number",
      default: "1",
      description: "Pages shown on each side of the current one.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Disables every link." },
    {
      name: "size",
      type: '"small" | "default" | "large"',
      default: '"default"',
      description: "The height of the links.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      description: "A string adds to the default utilities, a function replaces them.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "aria-label",
      type: "string",
      default: '"Pagination"',
      description: "Names the region.",
    },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming it." },
    { name: "aria-describedby", type: "string", description: "Id of an element describing it." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The region's host element." },
  ],
  renderProps: [{ name: "isDisabled", type: "boolean", description: "Every link is disabled." }],
  dataAttributes: [],
  keys: [
    { key: "Tab", action: "Moves to the next link." },
    { key: "Enter", action: "Goes to the focused link's page." },
  ],
  a11y: {
    role: "navigation",
    name: "aria-label or aria-labelledby",
    states: ["aria-current"],
    notes: ['The current page is aria-current="page"; each page link is named "Page n".'],
  },
  source: `const Demo = () => <Pagination pageCount={20} defaultPage={6} />;`,
};

export default doc;
