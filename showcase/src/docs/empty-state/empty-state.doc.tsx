import type { ComponentDoc } from "../shared/doc.ts";
import { axesOf } from "../shared/axes.ts";
import {
  Button,
  EmptyState,
  EmptyStateAction,
  EmptyStateDescription,
  EmptyStateIcon,
  EmptyStateTitle,
} from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <EmptyState className="w-full">
    <EmptyStateIcon name="folder" />
    <EmptyStateTitle>No projects yet</EmptyStateTitle>
    <EmptyStateDescription>Projects you open are listed here.</EmptyStateDescription>
    <EmptyStateAction>
      <Button>Open folder</Button>
    </EmptyStateAction>
  </EmptyState>
);
// #endregion

const doc: ComponentDoc = {
  name: "EmptyState",
  slug: "empty-state",
  group: "Layout",
  stage: "wide",
  description:
    "What stands where there is nothing to list: an icon, a title, a description and an action.",
  Demo,
  axes: axesOf({
    cell: 28,
    draw: () => (
      <EmptyState>
        <EmptyStateTitle>No results</EmptyStateTitle>
      </EmptyState>
    ),
    code: () => "<EmptyState><EmptyStateTitle>No results</EmptyStateTitle></EmptyState>",
  }),
  props: [
    { name: "size", type: "number", description: "On EmptyStateIcon: its size in rows." },
    {
      name: "className",
      type: "string | function",
      description: "A string adds classes; a function replaces them.",
    },
    {
      name: "children",
      type: "ReactNode",
      description:
        "`EmptyStateIcon`, `EmptyStateTitle`, `EmptyStateDescription` and `EmptyStateAction`.",
    },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "none",
    name: "none",
    states: [],
    notes: ["Use a `Heading` for the title when it starts a section of the page."],
  },
  source: `const Demo = () => (
  <EmptyState className="w-full">
    <EmptyStateIcon name="folder" />
    <EmptyStateTitle>No projects yet</EmptyStateTitle>
    <EmptyStateDescription>Projects you open are listed here.</EmptyStateDescription>
    <EmptyStateAction>
      <Button>Open folder</Button>
    </EmptyStateAction>
  </EmptyState>
);`,
};

export default doc;
