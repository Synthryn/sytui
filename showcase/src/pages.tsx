import type { AppPage } from "./app-page.ts";
import { Dashboard } from "./dashboard.tsx";
import { TokenEditor } from "./tokens.tsx";
import { PeopleTable } from "./directory.tsx";
import { EditorLayout } from "./editor.tsx";
import { SettingsForm } from "./settings.tsx";
import { TerminalEnvironment } from "./environment.tsx";

export const APP_PAGES: readonly AppPage[] = [
  {
    name: "Token editor",
    slug: "token-editor",
    group: "Tools",
    description:
      "Edit the theme colours live and export them as a Tailwind v4 @theme block, copied over OSC 52.",
    file: "tokens.tsx",
    Page: TokenEditor,
  },
  {
    name: "Terminal environment",
    slug: "terminal-environment",
    group: "Tools",
    description:
      "What useEnvironment() detects: SSH, multiplexer, terminal, graphics, keyboard, clipboard and notifications, each with its confidence and source.",
    file: "environment.tsx",
    Page: TerminalEnvironment,
  },
  {
    name: "Dashboard",
    slug: "dashboard",
    group: "Workflows",
    description:
      "Navigation, a period switch, four figures, a chart, meters and a table with a search and a filter, from library parts only.",
    file: "dashboard.tsx",
    Page: Dashboard,
  },
  {
    name: "Settings form",
    slug: "settings-form",
    group: "Workflows",
    description:
      "A sectioned account form: profile fields, a theme Select, switches and a radio group, a submit that validates and a Toast on success.",
    file: "settings.tsx",
    Page: SettingsForm,
  },
  {
    name: "Directory",
    slug: "directory",
    group: "Workflows",
    description:
      "A table with search, a team Select, sortable columns and multiple selection; a row opens its details in a Sheet.",
    file: "directory.tsx",
    Page: PeopleTable,
  },
  {
    name: "Editor layout",
    slug: "editor-layout",
    group: "Workflows",
    description:
      "An editor window sized to the terminal: file tree, tabbed code panes with line numbers, a File menu and a status bar.",
    file: "editor.tsx",
    Page: EditorLayout,
  },
];
