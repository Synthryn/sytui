// Six-family baseline fixture for the component consistency program (SYTUI-3047):
// Button, Input, Checkbox, List, Dialog and Tabs authored only through the public
// `sytui/ui` components. `--presentation` selects how they are styled:
//   default   first-party recipes, no per-instance paint
//   custom    a materially different palette plus class/part overrides
//   replaced  every recipe replaced by an empty one: structure only, no paint
// `--theme dark|light` picks the first-party palette for `default`.
// `--page controls|dialog` keeps the modal Dialog on its own page.
//   COLS=110 ROWS=30 python kittysim.py out.png -- node pilot-app.mjs --presentation default
import process from "node:process";
import { runReactApp } from "sytui";
import {
  Button,
  Checkbox,
  Dialog,
  Input,
  List,
  Stack,
  Tabs,
  Text,
  UI_THEME_PRESETS,
  withUIThemeGlyphs,
} from "sytui/ui";
import { createNativeScreen } from "./native-screen.mjs";

function option(name, fallback) {
  const flag = process.argv.indexOf(`--${name}`);
  return flag >= 0 ? process.argv[flag + 1] : fallback;
}

const presentation = option("presentation", "default");
const baseTheme = UI_THEME_PRESETS[option("theme", "dark")];

const row = (children, gap = 2) =>
  Stack({ direction: "row", gap, className: `row gap-${String(gap)}`, children });
const column = (children, gap = 1) =>
  Stack({ direction: "column", gap, className: `col gap-${String(gap)}`, children });
const caption = (text) => Text({ text, className: "fg-muted" });

const PARTS = {
  Button: ["root", "content"],
  Input: ["root", "input"],
  Checkbox: ["root", "content"],
  List: ["root", "item"],
  Tabs: ["root", "tablist", "tab", "tabpanel"],
  Dialog: ["root", "overlay", "content", "backdrop", "title", "description"],
};

/** Per-instance props for one family under the chosen presentation. */
function styling(family) {
  if (presentation === "replaced") {
    return {
      style: { recipe: "bare" },
      partStyles: Object.fromEntries(
        PARTS[family].map((part) => [part, { style: { recipe: "bare" } }]),
      ),
    };
  }
  if (presentation === "custom") {
    return { className: "bold", partStyles: { root: { className: "fg-warning" } } };
  }
  return {};
}

const theme =
  presentation === "replaced"
    ? { ...baseTheme, recipes: { ...baseTheme.recipes, bare: { base: {} } } }
    : presentation === "custom"
      ? withUIThemeGlyphs(UI_THEME_PRESETS.distinctive)
      : baseTheme;

const button = (label, extra = {}) =>
  Button({
    label,
    commandId: "noop",
    children: Text({ text: label }),
    ...extra,
    ...(presentation === "default" ? {} : styling("Button")),
  });

const controls = () => [
  caption("Button"),
  row([
    button("Primary", { variant: "primary" }),
    button("Secondary"),
    button("Ghost", { variant: "ghost" }),
    button("Danger", { variant: "danger" }),
    button("Disabled", { disabled: true }),
  ]),
  caption("Input, Checkbox"),
  row([
    Input({ label: "name", value: "Ada Lovelace", columns: 24, ...styling("Input") }),
    Input({
      label: "token",
      value: "bad",
      invalid: true,
      error: "Too short",
      columns: 24,
      ...styling("Input"),
    }),
    column(
      [
        Checkbox({ label: "Notify me", checked: true, ...styling("Checkbox") }),
        Checkbox({ label: "Unchecked", ...styling("Checkbox") }),
        Checkbox({ label: "Disabled", disabled: true, ...styling("Checkbox") }),
      ],
      0,
    ),
  ]),
  caption("List, Tabs"),
  row([
    List({
      label: "files",
      selectedId: "beta",
      items: [
        { id: "alpha", label: "alpha" },
        { id: "beta", label: "beta" },
        { id: "gamma", label: "gamma" },
      ],
      ...styling("List"),
    }),
    Tabs({
      label: "sections",
      activeId: "overview",
      columns: 40,
      items: [
        { id: "overview", label: "Overview", panel: Text({ text: "Overview panel" }) },
        { id: "activity", label: "Activity" },
        { id: "settings", label: "Settings" },
      ],
      ...styling("Tabs"),
    }),
  ]),
];

const dialog = () => [
  Text({ text: "Page content behind the dialog" }),
  Dialog({
    label: "Rename project",
    open: true,
    modal: true,
    layer: "modal",
    title: Text({ text: "Rename project", weight: "bold" }),
    description: "Choose a new name for this project",
    columns: 56,
    placementColumn: 12,
    placementRow: 5,
    children: row([button("Cancel"), button("Save", { variant: "primary" })]),
    ...styling("Dialog"),
  }),
];

const screen = createNativeScreen({
  initialState: null,
  view: () =>
    column(
      [
        Text({ text: `Baseline: ${presentation}`, className: "fg-heading bold" }),
        ...(option("page", "controls") === "dialog" ? dialog() : controls()),
      ],
      1,
    ),
});

await runReactApp({ theme, element: screen.element, actions: {} });
