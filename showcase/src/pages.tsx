import type { AppPage } from "./app-page.ts";
import { TokenEditor } from "./tokens.tsx";
import { EditorLayout, PeopleTable, SettingsForm } from "./workflows.tsx";

/** The pages beside the component docs: a theme tool and three app screens built from SyTUI components. */
export const APP_PAGES: readonly AppPage[] = [
  {
    name: "Token editor",
    slug: "token-editor",
    group: "Tools",
    description:
      "Edit the theme colours live and export them as a Tailwind v4 @theme block, copied over OSC 52.",
    Page: TokenEditor,
  },
  {
    name: "Settings form",
    slug: "settings-form",
    group: "Workflows",
    description:
      "An account form with required and checked fields, a submit that validates, and a Toast on success.",
    Page: SettingsForm,
  },
  {
    name: "Directory",
    slug: "directory",
    group: "Workflows",
    description:
      "A table with search, sortable columns and multiple selection; a row opens its details in a Sheet.",
    Page: PeopleTable,
  },
  {
    name: "Editor layout",
    slug: "editor-layout",
    group: "Workflows",
    description: "A file tree beside tabbed buffers, with a File menu and a status line.",
    Page: EditorLayout,
  },
];
