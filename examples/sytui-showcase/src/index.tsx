import { createElement, type ReactElement } from "react";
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
  DialogController,
  ListController,
  TableController,
  TabsController,
  TextInputController,
  dispatchControllerAction,
  type Controller,
  type ControllerSnapshot,
} from "sytui/ui";
import { PAGES, ShowcaseView, type ShowcasePage } from "./view.tsx";
import {
  DENSITIES,
  FONT_SIZE_RANGE,
  JOB_ROWS,
  NAV_IDS,
  PALETTE_ITEMS,
  SESSIONS,
  STEPS,
  SWATCHES,
  TAB_ITEMS,
  THEME_CARDS,
  TONES,
} from "./data.ts";
import { SHOWCASE_THEME } from "./themes.ts";

export {
  SHOWCASE_LIGHT_THEME,
  SHOWCASE_NO_COLOR_THEME,
  SHOWCASE_THEME,
  SHOWCASE_THEMES,
} from "./themes.ts";
export { PAGES, type ShowcasePage } from "./view.tsx";

/** Global shortcuts the showcase advertises with `Kbd` keycaps. */
export const SHOWCASE_KEYMAP = Object.freeze([
  Object.freeze({
    id: "showcase.palette.open",
    title: "open command palette",
    source: "application" as const,
    keys: "ctrl+k",
  }),
  Object.freeze({
    id: "showcase.session.new",
    title: "new session",
    source: "application" as const,
    keys: "ctrl+n",
  }),
]);

export interface ShowcaseState {
  readonly page: ShowcasePage;
  readonly paletteOpen: boolean;
  readonly dialogOpen: boolean;
  readonly sampleDialogOpen: boolean;
  readonly sampleDrawerOpen: boolean;
  /** The narrow-viewport navigation drawer. */
  readonly drawerOpen: boolean;
  readonly toastOpen: boolean;
  readonly selectOpen: boolean;
  readonly popoverOpen: boolean;
  readonly switchOn: boolean;
  readonly progress: number;
  readonly status: "ready" | "saved" | "sent";
  /** The Toggle pair on the actions page. */
  readonly bold: boolean;
  readonly italic: boolean;
  /** Stepper value on the forms page. */
  readonly fontSize: number;
  readonly density: "compact" | "comfortable" | "spacious";
  readonly theme: "midnight" | "paper" | "mono";
  readonly swatch: string;
  readonly chipOpen: boolean;
  /** Selected row of the navigation page's NavList. */
  readonly nav: string;
  /** Zero-based current step of the navigation page's Steps. */
  readonly step: number;
  /** Stars chosen in the primitives-built rating on the customization page. */
  readonly rating: number;
  /** Variant picked in the className demo on the customization page. */
  readonly tone: "primary" | "success" | "danger";
}

export interface ShowcaseControllers {
  readonly tabs: TabsController;
  readonly jobs: TableController;
  readonly sessions: ListController;
  readonly palette: ListController;
  readonly paletteQuery: TextInputController;
  readonly displayName: TextInputController;
  readonly composer: TextInputController;
  readonly select: ListController;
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
    page: "dashboard",
    paletteOpen: false,
    dialogOpen: false,
    sampleDialogOpen: false,
    sampleDrawerOpen: false,
    drawerOpen: false,
    toastOpen: false,
    selectOpen: false,
    popoverOpen: false,
    switchOn: true,
    progress: 68,
    status: "ready",
    bold: true,
    italic: false,
    fontSize: 14,
    density: "comfortable",
    theme: "midnight",
    swatch: "orange",
    chipOpen: true,
    nav: "inbox",
    step: 1,
    rating: 3,
    tone: "primary",
  });
  const unsubscribers = Object.values(controllers).map((controller) =>
    controller.subscribe(() => store.touch()),
  );
  const update = (updater: (state: ShowcaseState) => ShowcaseState): void => store.update(updater);
  const actions = createActions(controllers, update, store.getState);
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
    tabs: new TabsController({ items: TAB_ITEMS, selectedIndex: 0 }),
    jobs: new TableController({
      items: JOB_ROWS.map((row) => ({ id: String(row.id), label: String(row.id) })),
    }),
    sessions: new ListController({ items: SESSIONS, selectedIndex: 3 }),
    palette: new ListController({ items: PALETTE_ITEMS, selectedIndex: 0 }),
    paletteQuery: new TextInputController({ maxLength: 128 }),
    displayName: new TextInputController({ value: "showcase", maxLength: 128 }),
    composer: new TextInputController({ maxLength: 512 }),
    select: new ListController({
      items: ["dark", "light", "system"].map((id) => ({ id, label: id })),
    }),
    dialog: new DialogController({ focusableIds: ["showcase.confirm", "showcase.cancel"] }),
  });
}

type Update = (updater: (state: ShowcaseState) => ShowcaseState) => void;

function keyed<T extends string>(
  prefix: string,
  values: readonly T[],
  handler: (value: T) => void,
): SytuiActionHandlers {
  return Object.fromEntries(values.map((value) => [`${prefix}.${value}`, () => handler(value)]));
}

function createActions(
  controllers: ShowcaseControllers,
  update: Update,
  getState: () => ShowcaseState,
): SytuiActionHandlers {
  const select = (
    controller: ListController | TableController | TabsController,
    context: UIActionContext,
  ): void => {
    dispatchOrThrow(dispatchControllerAction(controller, context));
  };
  // Every list-like component binds the same `selection.*` commands; the open surface or page owns them.
  const navigate = (context: UIActionContext): void => {
    const state = getState();
    select(
      state.paletteOpen
        ? controllers.palette
        : state.selectOpen
          ? controllers.select
          : state.page === "dashboard"
            ? controllers.sessions
            : controllers.tabs,
      context,
    );
  };
  const pick = <K extends keyof ShowcaseState>(key: K, value: ShowcaseState[K]): (() => void) => {
    return () => update((state) => ({ ...state, [key]: value }));
  };
  const toggle = (key: "bold" | "italic" | "switchOn" | "chipOpen"): (() => void) => {
    return () => update((state) => ({ ...state, [key]: !state[key] }));
  };
  const step = (delta: number): (() => void) => {
    return () =>
      update((state) => ({
        ...state,
        fontSize: Math.min(
          FONT_SIZE_RANGE.max,
          Math.max(FONT_SIZE_RANGE.min, state.fontSize + delta),
        ),
      }));
  };
  return Object.freeze({
    "tabs.select": (context) => select(controllers.tabs, context),
    "sessions.select": (context) => select(controllers.sessions, context),
    "jobs.select": (context) => select(controllers.jobs, context),
    "selection.previous": navigate,
    "selection.next": navigate,
    "selection.first": navigate,
    "selection.last": navigate,
    ...keyed("showcase.page", PAGES, (page) =>
      update((state) => ({ ...state, page, drawerOpen: false })),
    ),
    ...keyed("showcase.density", DENSITIES, (density) => pick("density", density)()),
    ...keyed("showcase.theme-card", THEME_CARDS, (theme) => pick("theme", theme)()),
    ...keyed("showcase.swatch", SWATCHES, (swatch) => pick("swatch", swatch)()),
    ...keyed("showcase.navlist", NAV_IDS, (nav) => pick("nav", nav)()),
    "showcase.step.next": () =>
      update((state) => ({ ...state, step: Math.min(STEPS.length, state.step + 1) })),
    "showcase.step.previous": () =>
      update((state) => ({ ...state, step: Math.max(0, state.step - 1) })),
    ...keyed("showcase.tone", TONES, (tone) => pick("tone", tone)()),
    ...keyed("showcase.rating", ["1", "2", "3", "4", "5"] as const, (value) =>
      pick("rating", Number(value))(),
    ),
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
    "showcase.palette.open": pick("paletteOpen", true),
    "showcase.palette.close": pick("paletteOpen", false),
    "showcase.dialog.open": () => {
      dispatchOrThrow(controllers.dialog.open("showcase.open"));
      update((state) => ({ ...state, dialogOpen: true }));
    },
    "showcase.dialog.close": () => closeDialog(controllers.dialog, update),
    "showcase.sample-dialog.open": pick("sampleDialogOpen", true),
    "showcase.sample-dialog.close": pick("sampleDialogOpen", false),
    "showcase.sample-drawer.open": pick("sampleDrawerOpen", true),
    "showcase.sample-drawer.close": pick("sampleDrawerOpen", false),
    "showcase.confirm": () => {
      closeDialog(controllers.dialog, update);
      update((state) => ({ ...state, status: "saved" }));
    },
    "showcase.cancel": () => closeDialog(controllers.dialog, update),
    "showcase.toast.open": pick("toastOpen", true),
    "showcase.session.new": pick("toastOpen", true),
    "showcase.toast.close": pick("toastOpen", false),
    "showcase.drawer.open": pick("drawerOpen", true),
    "showcase.drawer.close": pick("drawerOpen", false),
    "showcase.popover.open": pick("popoverOpen", true),
    "showcase.popover.close": pick("popoverOpen", false),
    "showcase.select.open": pick("selectOpen", true),
    "showcase.select.close": pick("selectOpen", false),
    "showcase.select.select": (context) => {
      select(controllers.select, context);
      update((state) => ({ ...state, selectOpen: false }));
    },
    "showcase.switch.toggle": toggle("switchOn"),
    "showcase.bold.toggle": toggle("bold"),
    "showcase.italic.toggle": toggle("italic"),
    "showcase.chip.remove": pick("chipOpen", false),
    "showcase.chip.restore": pick("chipOpen", true),
    "showcase.font-size.decrement": step(-1),
    "showcase.font-size.increment": step(1),
    "showcase.form.submit": pick("status", "saved"),
    "composer.submit": pick("status", "sent"),
    "composer.cancel": pick("status", "ready"),
    "showcase.progress": () =>
      update((state) => ({ ...state, progress: Math.min(100, state.progress + 5) })),
  });
}

function closeDialog(controller: DialogController, update: Update): void {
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
    keymap: options.keymap ?? SHOWCASE_KEYMAP,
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
      keymap: options.keymap ?? SHOWCASE_KEYMAP,
      theme: options.theme ?? SHOWCASE_THEME,
    }).waitUntilExit();
  } finally {
    model.dispose();
  }
}
