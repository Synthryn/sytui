import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Link } from "../link/link.ts";
import { Breadcrumb } from "./breadcrumb.ts";
import { Breadcrumbs } from "./breadcrumbs.ts";

// #region demo
const Demo = () =>
  createElement(
    Breadcrumbs,
    { "aria-label": "Steps" },
    createElement(Breadcrumb, { id: "cart" }, createElement(Link, null, "Cart")),
    createElement(Breadcrumb, { id: "pay" }, createElement(Link, null, "Payment")),
  );
// #endregion

export default {
  name: "Breadcrumb",
  slug: "breadcrumb",
  group: "Navigation",
  description:
    "One step of a Breadcrumbs trail, usually holding a Link. It only describes the step: its id is the key given to onAction and its children are the content.",
  Demo,
  props: [
    {
      name: "id",
      type: "Key",
      description: "The step's key, passed to onAction; unique in the trail.",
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
      type: "ReactNode | (values) => ReactNode",
      description: "The step's content, usually a Link.",
    },
  ],
  renderProps: [
    { name: "isCurrent", type: "boolean", description: "The last step: the current page." },
    { name: "isDisabled", type: "boolean", description: "The trail is disabled." },
  ],
  dataAttributes: [{ name: "data-current", description: "The step is the last, the current one." }],
  keys: [],
  a11y: {
    role: "listitem",
    name: "The text of its Link",
    states: [],
    notes: [
      'The Link of the current step gets aria-current="page" (published as the link\'s `current` state) and is disabled; the step itself is never mounted by this element.',
    ],
  },
  source: `const Demo = () =>
  createElement(
    Breadcrumbs,
    { "aria-label": "Steps" },
    createElement(Breadcrumb, { id: "cart" }, createElement(Link, null, "Cart")),
    createElement(Breadcrumb, { id: "pay" }, createElement(Link, null, "Payment")),
  );`,
} satisfies ComponentDoc;
