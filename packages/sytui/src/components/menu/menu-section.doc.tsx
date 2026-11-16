import type { ComponentDoc } from "../shared/doc.ts";
import { Header } from "../shared/collections/index.ts";
import { Menu } from "./menu.ts";
import { MenuItem } from "./menu-item.ts";
import { MenuSection } from "./menu-section.ts";

// #region demo
const Demo = () => (
  <Menu aria-label="Edit">
    <MenuSection id="clipboard">
      <Header>Clipboard</Header>
      <MenuItem id="cut">Cut</MenuItem>
      <MenuItem id="copy">Copy</MenuItem>
    </MenuSection>
    <MenuSection id="document">
      <Header>Document</Header>
      <MenuItem id="save">Save</MenuItem>
    </MenuSection>
  </Menu>
);
// #endregion

export default {
  name: "MenuSection",
  slug: "menu-section",
  group: "Actions",
  description:
    "A titled group of Menu items. A Header child names it; keyboard navigation crosses sections.",
  Demo,
  props: [
    { name: "id", type: "Key", description: "The section's key; unique in the menu." },
    { name: "aria-label", type: "string", description: "Names the group when it has no Header." },
    {
      name: "items",
      type: "Iterable<T>",
      description: "The objects `children` renders as items, when `children` is a function.",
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
      description: "A Header first, then MenuItems; or a function of each of `items`.",
    },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [{ key: "ArrowDown / ArrowUp", action: "Moves across section boundaries." }],
  a11y: {
    role: "group",
    name: "its Header, or aria-label",
    states: [],
    notes: ["The group is labelled by the Header element it contains."],
  },
  source: `const Demo = () => (
  <Menu aria-label="Edit">
    <MenuSection id="clipboard">
      <Header>Clipboard</Header>
      <MenuItem id="cut">Cut</MenuItem>
      <MenuItem id="copy">Copy</MenuItem>
    </MenuSection>
    <MenuSection id="document">
      <Header>Document</Header>
      <MenuItem id="save">Save</MenuItem>
    </MenuSection>
  </Menu>
);`,
} satisfies ComponentDoc;
