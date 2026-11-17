import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { ToggleButton } from "../toggle-button/toggle-button.ts";
import { Toolbar } from "./toolbar.ts";
import { Group } from "../group/group.ts";
import { Menu } from "../menu/menu.ts";
import { MenuItem } from "../menu/menu-item.ts";
import { MenuTrigger } from "../menu/menu-trigger.ts";
import { Popover } from "../popover/popover.ts";
import { Separator } from "../separator/separator.ts";

// #region demo
const Demo = () => (
  <Toolbar aria-label="Clipboard">
    <Group aria-label="Edit">
      <Button size="sm" variant="secondary">
        Cut
      </Button>
      <Button size="sm" variant="secondary">
        Copy
      </Button>
      <Button size="sm" variant="secondary">
        Paste
      </Button>
    </Group>
    <Separator orientation="vertical" />
    <MenuTrigger>
      <Button size="sm" variant="secondary">
        More
      </Button>
      <Popover>
        <Menu aria-label="More">
          <MenuItem id="pdf">Export as PDF</MenuItem>
          <MenuItem id="print">Print</MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  </Toolbar>
);
// #endregion

// #region variant: Vertical
const Vertical = () => (
  <Toolbar aria-label="Tools" orientation="vertical">
    <Group aria-label="Edit" className="flex flex-col gap-1">
      <Button size="sm" variant="secondary">
        Cut
      </Button>
      <Button size="sm" variant="secondary">
        Copy
      </Button>
      <Button size="sm" variant="secondary">
        Paste
      </Button>
    </Group>
    <Separator />
    <ToggleButton>Bold</ToggleButton>
  </Toolbar>
);
// #endregion

export default {
  name: "Toolbar",
  slug: "toolbar",
  group: "Actions",
  description:
    "Groups controls into one toolbar. The arrow keys of its orientation move focus between them, and Tab leaves it.",
  Demo,
  variants: [
    {
      title: "Vertical",
      Demo: Vertical,
      source: `const Vertical = () => (
  <Toolbar aria-label="Tools" orientation="vertical">
    <Group aria-label="Edit" className="flex flex-col gap-1">
      <Button size="sm" variant="secondary">
        Cut
      </Button>
      <Button size="sm" variant="secondary">
        Copy
      </Button>
      <Button size="sm" variant="secondary">
        Paste
      </Button>
    </Group>
    <Separator />
    <ToggleButton>Bold</ToggleButton>
  </Toolbar>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      default: '"horizontal"',
      description:
        "Lays the controls out and picks the arrow keys: Left and Right, or Up and Down.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "Names the toolbar; without it the text of its controls names it.",
    },
    {
      name: "aria-labelledby",
      type: "string",
      description: "Id of the element naming the toolbar.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of ToolbarContext to read.",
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
      description: "The toolbar's controls.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The toolbar's host element." },
  ],
  renderProps: [
    { name: "orientation", type: '"horizontal" | "vertical"', description: "The layout axis." },
  ],
  dataAttributes: [
    { name: "data-orientation", description: "The layout axis, horizontal or vertical." },
  ],
  keys: [
    {
      key: "ArrowRight / ArrowLeft",
      action: "Moves focus to the next or previous control, wrapping (horizontal).",
    },
    {
      key: "ArrowDown / ArrowUp",
      action: "Moves focus to the next or previous control, wrapping (vertical).",
    },
    {
      key: "Tab",
      action:
        "Leaves the toolbar; Shift+Tab leaves it backwards. Tab back in returns to the control that was focused.",
    },
  ],
  a11y: {
    role: "toolbar",
    name: "aria-label",
    states: ["orientation"],
    notes: [
      "A toolbar with neither aria-label nor text is not published.",
      "Arrow keys in a text field stay with the caret.",
      "The toolbar publishes its `orientation` (horizontal by default).",
    ],
  },
  source: `const Demo = () => (
  <Toolbar aria-label="Clipboard">
    <Group aria-label="Edit">
      <Button size="sm" variant="secondary">
        Cut
      </Button>
      <Button size="sm" variant="secondary">
        Copy
      </Button>
      <Button size="sm" variant="secondary">
        Paste
      </Button>
    </Group>
    <Separator orientation="vertical" />
    <MenuTrigger>
      <Button size="sm" variant="secondary">
        More
      </Button>
      <Popover>
        <Menu aria-label="More">
          <MenuItem id="pdf">Export as PDF</MenuItem>
          <MenuItem id="print">Print</MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  </Toolbar>
);`,
} satisfies ComponentDoc;
