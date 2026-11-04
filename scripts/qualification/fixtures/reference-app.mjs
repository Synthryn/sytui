// Optional reference compositions for the component consistency program
// (SYTUI-3050): controls/settings, searchable list/detail and an agent
// transcript with its composer. Each is built only from public `sytui/ui`
// components and the layout primitives AppShell, ResponsiveShell, SplitPane,
// Row and Column; there is no app-owned paint and no application framework.
//   --composition settings|search|chat
//   --presentation default|custom|replaced   (same meaning as pilot-app.mjs)
import process from "node:process";
import { runReactApp } from "sytui";
import {
  AppShell,
  Button,
  Checkbox,
  Composer,
  Input,
  List,
  Navbar,
  ResponsiveShell,
  Sidebar,
  SplitPane,
  Stack,
  Switch,
  Text,
  Transcript,
  UI_THEME_PRESETS,
  withUIThemeGlyphs,
} from "sytui/ui";
import { createNativeScreen } from "./native-screen.mjs";

function option(name, fallback) {
  const flag = process.argv.indexOf(`--${name}`);
  return flag >= 0 ? process.argv[flag + 1] : fallback;
}

const composition = option("composition", "settings");
const presentation = option("presentation", "default");
const COLUMNS = 100;
const ROWS = 26;

const bare = { style: { recipe: "bare" } };
const bareParts = (...parts) => ({
  ...bare,
  partStyles: Object.fromEntries(parts.map((part) => [part, { style: { recipe: "bare" } }])),
});
/** Per-instance props that realise the chosen presentation for one family. */
const look = (...parts) => (presentation === "replaced" ? bareParts(...parts) : {});

const theme =
  presentation === "replaced"
    ? {
        ...UI_THEME_PRESETS.dark,
        recipes: { ...UI_THEME_PRESETS.dark.recipes, bare: { base: {} } },
      }
    : presentation === "custom"
      ? withUIThemeGlyphs(UI_THEME_PRESETS.distinctive)
      : UI_THEME_PRESETS.dark;

const row = (children, gap = 2) =>
  Stack({ direction: "row", gap, className: `row gap-${String(gap)}`, children });
const column = (children, gap = 1) =>
  Stack({ direction: "column", gap, className: `col gap-${String(gap)}`, children });
const button = (label, variant) =>
  Button({
    label,
    commandId: "noop",
    ...(variant === undefined ? {} : { variant }),
    children: Text({ text: label }),
    ...look("root", "content"),
  });

function settings() {
  const shellSize = {
    layout: {
      width: { kind: "cells", value: COLUMNS },
      height: { kind: "cells", value: ROWS },
    },
  };
  return AppShell({
    columns: COLUMNS,
    rows: ROWS,
    style: shellSize,
    navbar: Navbar({
      label: "Top bar",
      columns: COLUMNS,
      children: [Text({ text: "Settings", weight: "bold" })],
    }),
    sidebar: Sidebar({
      label: "Sections",
      width: 22,
      children: [
        List({
          selectedId: "general",
          items: [
            { id: "general", label: "General" },
            { id: "notifications", label: "Notifications" },
            { id: "billing", label: "Billing" },
          ],
          ...look("root", "item"),
        }),
      ],
    }),
    sidebarWidth: 22,
    children: column([
      Text({ text: "General", weight: "bold" }),
      Input({
        label: "display name",
        value: "Ada Lovelace",
        columns: 40,
        ...look("root", "input"),
      }),
      Switch({ label: "Dark mode", checked: true, ...look("root", "track", "thumb", "label") }),
      Checkbox({ label: "Email me about releases", checked: true, ...look("root", "content") }),
      row([button("Save", "primary"), button("Cancel")]),
    ]),
  });
}

function search() {
  const results = List({
    label: "results",
    selectedId: "dialog",
    items: [
      { id: "button", label: "Button" },
      { id: "dialog", label: "Dialog" },
      { id: "tabs", label: "Tabs" },
      { id: "table", label: "Table" },
    ],
    ...look("root", "item"),
  });
  return ResponsiveShell({
    columns: COLUMNS,
    children: column([
      Input({
        label: "search",
        placeholder: "Search components",
        value: "d",
        columns: 40,
        ...look("root", "input"),
      }),
      SplitPane({
        columns: COLUMNS - 4,
        rows: 10,
        orientation: "horizontal",
        panes: [
          results,
          column([
            Text({ text: "Dialog", weight: "bold" }),
            Text({ text: "A modal surface that asks for attention.", tone: "muted" }),
            row([button("Open", "primary"), button("Docs")]),
          ]),
        ],
      }),
    ]),
  });
}

function chat() {
  return column([
    Transcript({
      label: "conversation",
      columns: COLUMNS - 2,
      entries: [
        { id: "1", role: "user", content: "Why did the build fail?", kind: "plain", label: "you" },
        {
          id: "2",
          role: "assistant",
          content: "The ui package test timed out on the slow runner; a retry passed.",
          kind: "plain",
          label: "assistant",
        },
      ],
    }),
    Composer({
      label: "message",
      placeholder: "Write a message…",
      columns: COLUMNS - 2,
      height: 4,
      ...look("root", "editor", "actions"),
    }),
  ]);
}

const COMPOSITIONS = { settings, search, chat };
const screen = createNativeScreen({ initialState: null, view: () => COMPOSITIONS[composition]() });

await runReactApp({ theme, element: screen.element, actions: {} });
