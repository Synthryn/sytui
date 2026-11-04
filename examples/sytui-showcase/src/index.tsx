import { createElement, useSyncExternalStore, type ReactElement } from "react";
import {
  AppShell,
  Button,
  CommandPalette,
  KeyboardLegend,
  List,
  Navbar,
  Progress,
  Sidebar,
  Stack,
  StatusBar,
  Tabs,
  Text,
  Tree,
  useRenderContext,
  type TableRow,
} from "@sytui/react";
import { createHostedApp } from "sytui/_internal/host";
import {
  run,
  type SytuiRunReceipt,
  type SytuiActionHandlers,
  type SytuiApp,
  type SytuiAppOptions,
  type UIActionContext,
} from "sytui";
import { createShowcaseStore, type ShowcaseStore } from "./store.ts";
import {
  cx,
  type TableColumn,
  type TranscriptEntry,
  ComboboxController,
  ContextMenuController,
  DialogController,
  ListController,
  MenuController,
  type MenuControllerInstance,
  TableController,
  TabsController,
  TextInputController,
  TranscriptController,
  VirtualizationController,
  dispatchControllerAction,
  type Controller,
  type ControllerSnapshot,
} from "sytui/ui";
import {
  renderControlPanels,
  renderContentPanels,
  renderDataPanels,
  renderRichStyleComposition,
  renderOverlaySamples,
  renderResponsiveRecipe,
  renderThemePanel,
} from "./view-controls.tsx";
import { DASHBOARD_MIN_COLUMNS, renderDashboard } from "./dashboard.tsx";
import { createEditorController } from "./editor.ts";
import { SHOWCASE_THEME } from "./themes.ts";

export {
  SHOWCASE_LIGHT_THEME,
  SHOWCASE_NO_COLOR_THEME,
  SHOWCASE_THEME,
  SHOWCASE_THEMES,
} from "./themes.ts";

const PROJECT_ITEMS = Object.freeze([
  Object.freeze({ id: "core", label: "core", description: "renderer and contracts" }),
  Object.freeze({ id: "ui", label: "ui", description: "public component catalogue" }),
  Object.freeze({ id: "docs", label: "docs", description: "examples and guides" }),
]);
const JOB_ROWS: readonly TableRow[] = Object.freeze([
  Object.freeze({ id: "compile", cells: ["compile", "ready", "12s"], commandId: "jobs.select" }),
  Object.freeze({ id: "tests", cells: ["tests", "running", "8s"], commandId: "jobs.select" }),
  Object.freeze({ id: "release", cells: ["release", "queued", "--"], commandId: "jobs.select" }),
]);
const JOB_COLUMNS: readonly TableColumn[] = Object.freeze([
  Object.freeze({ id: "name", label: "job" }),
  Object.freeze({ id: "state", label: "state" }),
  Object.freeze({ id: "age", label: "age" }),
]);
const TAB_ITEMS = Object.freeze([
  Object.freeze({ id: "overview", label: "overview", commandId: "tabs.select" }),
  Object.freeze({ id: "activity", label: "activity", commandId: "tabs.select" }),
  Object.freeze({ id: "tokens", label: "tokens", commandId: "tabs.select" }),
]);
const PALETTE_ITEMS = Object.freeze([
  Object.freeze({ id: "palette.toast", label: "show toast", commandId: "palette.execute" }),
  Object.freeze({ id: "palette.dialog", label: "open dialog", commandId: "palette.execute" }),
  Object.freeze({
    id: "palette.progress",
    label: "advance progress",
    commandId: "palette.execute",
  }),
]);
const TRANSCRIPT_ENTRIES: readonly TranscriptEntry[] = Object.freeze([
  Object.freeze({
    id: "assistant-1",
    role: "assistant",
    kind: "markdown",
    content: "## streaming transcript\n\nThe same tree works at every width.",
  }),
  Object.freeze({
    id: "tool-1",
    role: "tool",
    kind: "code",
    language: "typescript",
    content: "render({ columns: 80 });",
  }),
]);
const TREE_ITEMS = Object.freeze([
  Object.freeze({
    id: "workspace",
    label: "workspace",
    expanded: true,
    children: Object.freeze([
      Object.freeze({ id: "packages", label: "packages", description: "14 packages" }),
      Object.freeze({ id: "examples", label: "examples", description: "showcase apps" }),
    ]),
  }),
  Object.freeze({ id: "tasks", label: "tasks", description: "release checklist" }),
]);

export interface ShowcaseState {
  readonly columns: number;
  readonly paletteOpen: boolean;
  readonly dialogOpen: boolean;
  readonly sampleDialogOpen: boolean;
  readonly sampleDrawerOpen: boolean;
  readonly drawerOpen: boolean;
  readonly toastOpen: boolean;
  readonly selectOpen: boolean;
  readonly comboOpen: boolean;
  readonly contextOpen: boolean;
  readonly popoverOpen: boolean;
  readonly treeExpanded: boolean;
  readonly switchOn: boolean;
  readonly radioOn: boolean;
  readonly checked: boolean;
  readonly progress: number;
  readonly status: "ready" | "saved" | "sent";
  readonly clipboard: string;
  readonly editorStatus: "selected" | "copied" | "cut" | "pasted" | "composing";
  readonly styleIntent: "rich" | "cell-safe";
}

export interface ShowcaseControllers {
  readonly tabs: TabsController;
  readonly projects: ListController;
  readonly jobs: TableController;
  readonly palette: ListController;
  readonly paletteQuery: TextInputController;
  readonly displayName: TextInputController;
  readonly editor: TextInputController;
  readonly composer: TextInputController;
  readonly transcript: TranscriptController;
  readonly activity: VirtualizationController;
  readonly select: ListController;
  readonly combobox: ComboboxController;
  readonly contextMenu: ContextMenuController;
  readonly menu: MenuControllerInstance;
  readonly dialog: DialogController;
}

type ShowcaseControllerMap = ShowcaseControllers &
  Readonly<Record<string, Controller<ControllerSnapshot>>>;

export interface ShowcaseModel {
  /** The showcase state; controller notifications also move its revision. */
  readonly store: ShowcaseStore<ShowcaseState>;
  /** The showcase as one React element, for `run` or a test root. */
  readonly element: ReactElement;
  readonly controllers: ShowcaseControllers;
  readonly actions: SytuiActionHandlers;
  readonly dispose: () => void;
}

export type ShowcaseOptions = Omit<SytuiAppOptions, "actions" | "inputBinding" | "inputBindings">;

export interface ShowcaseApp {
  readonly app: SytuiApp<null>;
  readonly model: ShowcaseModel;
  readonly close: () => ReturnType<SytuiApp<ShowcaseState>["close"]>;
}

export function createShowcaseModel(): ShowcaseModel {
  const controllers = createControllers();
  const store = createShowcaseStore<ShowcaseState>({
    columns: 80,
    paletteOpen: false,
    dialogOpen: false,
    sampleDialogOpen: false,
    sampleDrawerOpen: false,
    drawerOpen: false,
    toastOpen: false,
    selectOpen: false,
    comboOpen: false,
    contextOpen: false,
    popoverOpen: false,
    treeExpanded: true,
    switchOn: true,
    radioOn: false,
    checked: true,
    progress: 68,
    status: "ready",
    clipboard: "",
    editorStatus: "selected",
    styleIntent: "rich",
  });
  const unsubscribers = Object.values(controllers).map((controller) =>
    controller.subscribe(() => store.touch()),
  );
  const update = (updater: (state: ShowcaseState) => ShowcaseState): void => store.update(updater);
  const actions = createActions(controllers, update, () => store.getState());
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const unsubscribe of unsubscribers) unsubscribe();
    store.dispose();
    for (const controller of Object.values(controllers)) controller.dispose();
  };
  return Object.freeze({
    store,
    element: createElement(ShowcaseView, { store, controllers }),
    controllers,
    actions,
    dispose,
  });
}

function createControllers(): ShowcaseControllerMap {
  return Object.freeze({
    tabs: new TabsController({ items: TAB_ITEMS.map(controllerItem), selectedIndex: 0 }),
    projects: new ListController({ items: PROJECT_ITEMS.map(controllerItem), selectedIndex: 0 }),
    jobs: new TableController({
      items: JOB_ROWS.map((row) => controllerItem(String(row.id))),
    }),
    palette: new ListController({ items: PALETTE_ITEMS.map(controllerItem), selectedIndex: 0 }),
    paletteQuery: new TextInputController({ maxLength: 128 }),
    displayName: new TextInputController({ value: "showcase", maxLength: 128 }),
    editor: createEditorController(),
    composer: new TextInputController({ value: "Try a command", maxLength: 512 }),
    transcript: new TranscriptController({ entries: TRANSCRIPT_ENTRIES, maxEntries: 256 }),
    activity: new VirtualizationController({ itemCount: 10_000, viewportSize: 5, overscan: 2 }),
    select: new ListController({ items: ["dark", "light", "system"].map(controllerItem) }),
    combobox: new ComboboxController({ items: ["alpha", "beta", "gamma"].map(controllerItem) }),
    contextMenu: new ContextMenuController({ items: ["copy", "inspect"].map(controllerItem) }),
    menu: new MenuController({ items: ["open", "rename", "archive"].map(controllerItem) }),
    dialog: new DialogController({ focusableIds: ["showcase.confirm", "showcase.cancel"] }),
  });
}

function controllerItem(item: string | { readonly id: string; readonly label: string }): {
  readonly id: string;
  readonly label: string;
} {
  return typeof item === "string" ? { id: item, label: item } : { id: item.id, label: item.label };
}

function createActions(
  controllers: ShowcaseControllers,
  update: (updater: (state: ShowcaseState) => ShowcaseState) => void,
  read: () => ShowcaseState,
): SytuiActionHandlers {
  const select = (
    controller: ListController | TableController | TabsController,
    context: UIActionContext,
  ): void => {
    dispatchOrThrow(dispatchControllerAction(controller, context));
  };
  return Object.freeze({
    "tabs.select": (context) => select(controllers.tabs, context),
    "projects.select": (context) => select(controllers.projects, context),
    "jobs.select": (context) => select(controllers.jobs, context),
    "selection.previous": (context) => select(controllers.tabs, context),
    "selection.next": (context) => select(controllers.tabs, context),
    "selection.first": (context) => select(controllers.tabs, context),
    "selection.last": (context) => select(controllers.tabs, context),
    "palette.execute": (context) => {
      select(controllers.palette, context);
      const item = controllers.palette.snapshot.items[controllers.palette.snapshot.activeIndex];
      update((state) => ({
        ...state,
        paletteOpen: false,
        dialogOpen: item?.id === "palette.dialog" ? true : state.dialogOpen,
        toastOpen: item?.id === "palette.toast" ? true : state.toastOpen,
        progress:
          item?.id === "palette.progress" ? Math.min(100, state.progress + 8) : state.progress,
      }));
    },
    "showcase.palette.open": () => update((state) => ({ ...state, paletteOpen: true })),
    "showcase.palette.close": () => update((state) => ({ ...state, paletteOpen: false })),
    "showcase.dialog.open": () => {
      dispatchOrThrow(controllers.dialog.open("showcase.open"));
      update((state) => ({ ...state, dialogOpen: true }));
    },
    "showcase.dialog.close": () => closeDialog(controllers.dialog, update),
    "showcase.sample-dialog.open": () => update((state) => ({ ...state, sampleDialogOpen: true })),
    "showcase.sample-dialog.close": () =>
      update((state) => ({ ...state, sampleDialogOpen: false })),
    "showcase.sample-drawer.open": () => update((state) => ({ ...state, sampleDrawerOpen: true })),
    "showcase.sample-drawer.close": () =>
      update((state) => ({ ...state, sampleDrawerOpen: false })),
    "showcase.confirm": () => {
      closeDialog(controllers.dialog, update);
      update((state) => ({ ...state, status: "saved" }));
    },
    "showcase.cancel": () => closeDialog(controllers.dialog, update),
    "showcase.toast.open": () => update((state) => ({ ...state, toastOpen: true })),
    "showcase.toast.close": () => update((state) => ({ ...state, toastOpen: false })),
    "showcase.drawer.open": () => update((state) => ({ ...state, drawerOpen: true })),
    "showcase.drawer.close": () => update((state) => ({ ...state, drawerOpen: false })),
    "showcase.popover.open": () => update((state) => ({ ...state, popoverOpen: true })),
    "showcase.popover.close": () => update((state) => ({ ...state, popoverOpen: false })),
    "showcase.select.open": () => update((state) => ({ ...state, selectOpen: true })),
    "showcase.select.close": () => update((state) => ({ ...state, selectOpen: false })),
    "showcase.select.select": (context) => {
      select(controllers.select, context);
      update((state) => ({ ...state, selectOpen: false }));
    },
    "showcase.combo.open": () => {
      dispatchOrThrow(controllers.combobox.setOpen(true));
      update((state) => ({ ...state, comboOpen: true }));
    },
    "showcase.combo.close": () => {
      dispatchOrThrow(controllers.combobox.setOpen(false));
      update((state) => ({ ...state, comboOpen: false }));
    },
    "showcase.combo.select": (context) => {
      select(controllers.combobox, context);
      update((state) => ({ ...state, comboOpen: false }));
    },
    "showcase.context.open": () => {
      dispatchOrThrow(controllers.contextMenu.setOpen(true));
      update((state) => ({ ...state, contextOpen: true }));
    },
    "showcase.context.close": () => {
      dispatchOrThrow(controllers.contextMenu.setOpen(false));
      update((state) => ({ ...state, contextOpen: false }));
    },
    "showcase.context.select": (context) => {
      select(controllers.contextMenu, context);
      update((state) => ({ ...state, contextOpen: false }));
    },
    "showcase.menu.select": (context) => select(controllers.menu, context),
    "showcase.tree.toggle": () =>
      update((state) => ({ ...state, treeExpanded: !state.treeExpanded })),
    "showcase.switch.toggle": () => update((state) => ({ ...state, switchOn: !state.switchOn })),
    "showcase.style.toggle": () =>
      update((state) => ({
        ...state,
        styleIntent: state.styleIntent === "rich" ? "cell-safe" : "rich",
      })),
    "showcase.radio.select": () => update((state) => ({ ...state, radioOn: true })),
    "showcase.checkbox.toggle": () => update((state) => ({ ...state, checked: !state.checked })),
    "showcase.form.submit": () => update((state) => ({ ...state, status: "saved" })),
    ...createEditorActions(controllers, update, read),
    "composer.submit": () => update((state) => ({ ...state, status: "sent" })),
    "composer.cancel": () => update((state) => ({ ...state, status: "ready" })),
    "showcase.progress": () =>
      update((state) => ({ ...state, progress: Math.min(100, state.progress + 5) })),
    "virtualization.scroll": (context) => {
      dispatchOrThrow(
        dispatchControllerAction(controllers.activity, context, {
          delta: context.inputRoute === "pointer" ? 3 : 1,
        }),
      );
    },
  });
}

function createEditorActions(
  controllers: ShowcaseControllers,
  update: (updater: (state: ShowcaseState) => ShowcaseState) => void,
  read: () => ShowcaseState,
): SytuiActionHandlers {
  return Object.freeze({
    "showcase.editor.select": () => {
      dispatchOrThrow(controllers.editor.setSelection(0, "Select this".length));
      update((state) => ({ ...state, editorStatus: "selected" }));
    },
    "showcase.editor.copy": () => {
      const clipboard = dispatchOrThrow(controllers.editor.copy());
      update((state) => ({ ...state, clipboard, editorStatus: "copied" }));
    },
    "showcase.editor.cut": () => {
      let clipboard = "";
      dispatchOrThrow(
        controllers.editor.cut((selectedText) => {
          clipboard = selectedText;
          return true;
        }),
      );
      update((state) => ({ ...state, clipboard, editorStatus: "cut" }));
    },
    "showcase.editor.paste": () => {
      const clipboard = read().clipboard;
      dispatchOrThrow(controllers.editor.paste(clipboard.length > 0 ? clipboard : "pasted text"));
      update((state) => ({ ...state, editorStatus: "pasted" }));
    },
    "showcase.editor.ime.start": () => {
      if (controllers.editor.snapshot.composition === null) {
        dispatchOrThrow(controllers.editor.startComposition("かな"));
      }
      update((state) => ({ ...state, editorStatus: "composing" }));
    },
    "showcase.editor.ime.update": () => {
      if (controllers.editor.snapshot.composition === null) {
        dispatchOrThrow(controllers.editor.startComposition("かな文字"));
      } else {
        dispatchOrThrow(controllers.editor.updateComposition("かな文字"));
      }
      update((state) => ({ ...state, editorStatus: "composing" }));
    },
    "showcase.editor.ime.end": () => {
      if (controllers.editor.snapshot.composition !== null) {
        dispatchOrThrow(controllers.editor.endComposition());
      }
      update((state) => ({ ...state, editorStatus: "pasted" }));
    },
    "showcase.editor.save": () => update((state) => ({ ...state, status: "saved" })),
    "showcase.editor.cancel": () => {
      if (controllers.editor.snapshot.composition !== null) {
        dispatchOrThrow(controllers.editor.cancelComposition());
      }
      update((state) => ({ ...state, editorStatus: "selected" }));
    },
  });
}

function closeDialog(
  controller: DialogController,
  update: (updater: (state: ShowcaseState) => ShowcaseState) => void,
): void {
  dispatchOrThrow(controller.close());
  update((state) => ({ ...state, dialogOpen: false }));
}

function dispatchOrThrow<T>(
  result:
    | Readonly<{ readonly ok: true; readonly value: T }>
    | Readonly<{ readonly ok: false; readonly error: { readonly remedy: string } }>,
): T {
  if (!result.ok) throw new Error(result.error.remedy);
  return result.value;
}

export function createShowcaseApp(options: ShowcaseOptions = {}): ShowcaseApp {
  const model = createShowcaseModel();
  const app = createHostedApp({
    ...options,
    actions: model.actions,
    element: model.element,
    theme: options.theme ?? SHOWCASE_THEME,
  });
  return Object.freeze({
    app,
    model,
    close: async () => {
      try {
        return await app.close();
      } finally {
        model.dispose();
      }
    },
  });
}

export async function runShowcase(options: ShowcaseOptions = {}): Promise<SytuiRunReceipt> {
  const model = createShowcaseModel();
  try {
    return await run(model.element, {
      ...options,
      actions: model.actions,
      theme: options.theme ?? SHOWCASE_THEME,
    }).waitUntilExit();
  } finally {
    model.dispose();
  }
}

interface ShowcaseViewProps {
  readonly store: ShowcaseStore<ShowcaseState>;
  readonly controllers: ShowcaseControllers;
}

/** The whole showcase as one React component over its store and controllers. */
export function ShowcaseView({ store, controllers }: ShowcaseViewProps): ReactElement {
  const { state } = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { viewport } = useRenderContext();
  const columns = viewport.columns;
  const rows = viewport.rows;
  const narrow = columns < 40;
  const drawerMountedOpen = state.drawerOpen && narrow && rows > 2;
  const sidebarLabel = narrow ? "nav" : "catalogue navigation";
  return (
    <AppShell
      id="showcase"
      label="sytui showcase"
      columns={columns}
      navbar={renderNavbar(columns)}
      sidebar={renderSidebar(state, controllers, columns >= 40 && columns < 80)}
      sidebarLabel={sidebarLabel}
      sidebarWidth={showcaseSidebarWidth(columns)}
      sidebarNarrowMode="drawer"
      sidebarOpen={state.drawerOpen}
      sidebarToggleCommandId="showcase.drawer.open"
      sidebarCloseCommandId="showcase.drawer.close"
      statusBar={renderStatusBar(state, columns)}
      className={cx("col fg-text", !drawerMountedOpen && "bg-canvas", narrow && "overflow-clip")}
    >
      {columns <= 20
        ? renderCompactMain(state, controllers, columns, rows)
        : renderMain(state, controllers, columns)}
    </AppShell>
  );
}

function renderCompactMain(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
  columns: number,
  rows: number,
): ReactElement {
  const activeTab = selectedControllerId(controllers.tabs) ?? "overview";
  const tabs = TAB_ITEMS.map((item) => ({
    ...item,
    label: item.id === "overview" ? "overview" : item.id === "activity" ? "act" : "tok",
  }));
  return (
    <Stack label="showcase content" direction="column" gap={0} className="col overflow-clip">
      <Tabs
        label="showcase sections"
        columns={columns}
        items={tabs.map((item) => ({
          ...item,
          panel: <Text text={`${item.label} view`} className="fg-muted" />,
        }))}
        activeId={activeTab}
        controller={controllers.tabs}
        className={cx("row", "gap-1", "bg-surface", "selected:bg-selection")}
      />
      <Stack label="theme and state" direction="column" gap={0} className="col">
        <Text text="theme dark" className="fg-heading bold" />
        <Text text={`content ${state.status}`} className="fg-muted" />
      </Stack>
      <Progress
        label="progress"
        value={state.progress}
        columns={columns}
        width={Math.max(4, columns - 2)}
        className="fg-accent"
        style={{ layout: { padding: 0 } }}
      />
      <Button
        label="advance progress"
        commandId="showcase.progress"
        style={{ layout: { padding: 0 } }}
      >
        <Text text={`advance ${state.progress}%`} />
      </Button>
      <KeyboardLegend
        label="showcase shortcuts"
        columns={columns}
        items={[
          { label: "tabs", keys: ["Left/Right"] },
          { label: "palette", keys: ["Ctrl+K P"] },
          { label: "activate", keys: ["Enter"] },
          { label: "close", keys: ["Escape"] },
        ]}
        className={cx("col", "gap-1", "p-1", "bg-surface")}
      />
      {rows >= 80
        ? [
            <StatusBar
              label="compact status"
              columns={columns}
              compact={true}
              items={[
                { id: "compact.status.state", label: "state", value: state.status },
                { id: "compact.status.progress", label: "progress", value: `${state.progress}%` },
              ]}
            />,
            renderResponsiveRecipe(columns),
            renderRichStyleComposition(state, columns),
          ]
        : []}
      <CommandPalette
        id="showcase.palette"
        label="showcase command palette"
        description="local catalogue actions"
        open={state.paletteOpen}
        controller={controllers.palette}
        queryController={controllers.paletteQuery}
        closeCommandId="showcase.palette.close"
        items={[
          { id: "palette.toast", label: "show toast", commandId: "palette.execute" },
          { id: "palette.dialog", label: "open dialog", commandId: "palette.execute" },
          { id: "palette.progress", label: "advance progress", commandId: "palette.execute" },
        ]}
      />
    </Stack>
  );
}

function renderNavbar(columns: number): ReactElement {
  const paletteButton = (
    <Button
      id="showcase.palette-button"
      label="open command palette"
      commandId="showcase.palette.open"
      bindings={[
        {
          commandId: "showcase.palette.open",
          title: "open command palette",
          keyboardRoutes: [{ keys: ["Control+K", "P"] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ]}
      className={cx("bg-surface", "focus:bg-focus")}
      style={{ layout: { padding: 0 } }}
    >
      <Text text="palette" />
    </Button>
  );
  return (
    <Navbar
      columns={columns}
      label="showcase navigation"
      className={cx("row", "gap-1", "bg-raised")}
    >
      {columns < 40
        ? [<Text text="SyTUI showcase" className="fg-accent bold" />, paletteButton]
        : columns < 120
          ? [
              <Text text={`SyTUI showcase ${columns} columns`} className="fg-accent bold" />,
              paletteButton,
            ]
          : [
              <Text text="SyTUI showcase" className="fg-accent bold" />,
              <Text text={`${columns} columns`} className="fg-muted" />,
              paletteButton,
              navigationButton(
                "showcase.dialog-button",
                "open confirmation dialog",
                "showcase.dialog.open",
                "dialog",
              ),
              navigationButton(
                "showcase.sample-dialog-button",
                "open dialog sample",
                "showcase.sample-dialog.open",
                "sample",
              ),
              navigationButton(
                "showcase.sample-drawer-button",
                "open drawer sample",
                "showcase.sample-drawer.open",
                "drawer",
              ),
              navigationButton(
                "showcase.toast-button",
                "show toast",
                "showcase.toast.open",
                "toast",
              ),
            ]}
    </Navbar>
  );
}

function navigationButton(
  id: string,
  label: string,
  commandId: string,
  text: string,
): ReactElement {
  return (
    <Button
      id={id}
      label={label}
      commandId={commandId}
      className="border-0 rounded-none"
      style={{ layout: { padding: 0 } }}
    >
      <Text text={text} />
    </Button>
  );
}

function renderSidebar(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
  compact: boolean,
): ReactElement {
  const projectDescriptions = compact
    ? { core: "renderer", ui: "components", docs: "guides" }
    : { core: "renderer and contracts", ui: "component catalogue", docs: "examples and guides" };
  const treeDescriptions = compact
    ? { packages: "14 pkg", examples: "apps", tasks: "checklist" }
    : { packages: "14 packages", examples: "showcase apps", tasks: "release checklist" };
  return (
    <Sidebar label="catalogue navigation" className={cx("col", "gap-1", "p-1", "bg-surface")}>
      <Text text="surfaces" className="fg-heading bold" />
      <List
        label="projects"
        items={PROJECT_ITEMS.map((item) => ({
          ...item,
          description: projectDescriptions[item.id],
          commandId: "projects.select",
        }))}
        selectedId={selectedControllerId(controllers.projects)}
        controller={controllers.projects}
        maxVisibleItems={3}
        className={cx("col", "gap-1", "selected:bg-selection", "focus-within:border-focus")}
      />
      <Tree
        label="workspace tree"
        items={TREE_ITEMS.map((item) => ({
          ...item,
          ...(item.id === "workspace" ? {} : { description: treeDescriptions[item.id] }),
          expanded: item.id === "workspace" ? state.treeExpanded : false,
          toggleCommandId: "showcase.tree.toggle",
        }))}
        selectedId="packages"
        maxVisibleItems={6}
      />
      <Button label="open navigation drawer" commandId="showcase.drawer.open">
        <Text text={compact ? "open" : "open rail"} />
      </Button>
    </Sidebar>
  );
}

function renderStatusBar(state: ShowcaseState, columns: number): ReactElement {
  return (
    <StatusBar
      label="showcase status"
      columns={columns}
      compact={columns < 80}
      items={[
        { id: "status.state", label: "state", value: state.status, tone: "success" },
        { id: "status.progress", label: "progress", value: `${state.progress}%`, tone: "accent" },
        ...(columns < 40
          ? []
          : [
              {
                id: "status.mode",
                label: "mode",
                value: columns < 80 ? "compact" : "wide",
                tone: "muted" as const,
              },
            ]),
      ]}
    />
  );
}

function renderMain(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
  columns: number,
): ReactElement {
  const contentColumns = showcaseContentColumns(columns);
  const activeTab = selectedControllerId(controllers.tabs) ?? "overview";
  const tabItems = TAB_ITEMS.map((item) => ({
    ...item,
    label:
      contentColumns < 40
        ? item.id === "overview"
          ? "overview"
          : item.id === "activity"
            ? "act"
            : "tok"
        : item.label,
  }));
  return (
    <Stack
      label="showcase content"
      direction="column"
      gap={1}
      className={cx("col", "gap-1", "p-1", "overflow-clip")}
    >
      <Tabs
        label="showcase sections"
        items={tabItems.map((item) => ({
          ...item,
          panel: <Text text={`${item.label} section`} className="fg-muted" />,
        }))}
        activeId={activeTab}
        controller={controllers.tabs}
        className={cx("row", "gap-1", "p-1", "bg-surface", "selected:bg-selection")}
      />
      {contentColumns >= DASHBOARD_MIN_COLUMNS ? [renderDashboard(state, contentColumns - 2)] : []}
      {renderResponsiveRecipe(contentColumns)}
      {renderThemePanel(contentColumns)}
      {renderRichStyleComposition(state, contentColumns)}
      {renderControlPanels(state, controllers, contentColumns)}
      {renderDataPanels(state, controllers, contentColumns, JOB_COLUMNS, JOB_ROWS)}
      {renderContentPanels(controllers, contentColumns)}
      {renderOverlaySamples(state, controllers)}
      <KeyboardLegend
        label="showcase shortcuts"
        items={[
          { label: "change tab", keys: ["left", "right"] },
          { label: "command palette", keys: ["Control+K", "P"] },
          { label: "activate", keys: ["enter"] },
          { label: "close overlay", keys: ["escape"] },
        ]}
        className={cx("col", "gap-1", "p-1", "bg-surface")}
      />
    </Stack>
  );
}

function selectedControllerId(
  controller: ListController | TableController | TabsController,
): string | undefined {
  const item = controller.snapshot.items[controller.snapshot.activeIndex];
  return item?.id;
}

function showcaseSidebarWidth(columns: number): number {
  return columns >= 40 && columns < 80 ? 15 : 23;
}

function showcaseContentColumns(columns: number): number {
  return columns >= 40 ? columns - showcaseSidebarWidth(columns) : columns;
}
