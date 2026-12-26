import type { ComponentDoc } from "./docs/shared/doc.ts";
import {
  useCallback,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { COMPONENT_DOCS, GROUP_ORDER } from "./docs/docs-registry.ts";
import {
  Button,
  Group,
  Heading,
  Input,
  Link,
  ListBox,
  ListBoxItem,
  Popover,
  type LinkProps,
  Text,
  SearchField,
  Select,
  SelectValue,
  ThemeProvider,
  ToggleButton,
  ToggleButtonGroup,
  Toolbar,
  componentThemeCss,
  run,
  type DirectHandle,
  useApp,
  useClipboard,
  useEnvironment,
  useNotify,
  useRenderContext,
  type SytuiClipboard,
  type SytuiEnvironment,
  type SytuiNotify,
  Icon,
  ScrollPanel,
} from "@synthryn/sytui";
import type { AppPage, AppPageProps } from "./app-page.ts";
import { filterDocs } from "./filter.ts";
import { DocPage, ROLE } from "./page.tsx";
import { IconLabel } from "./icon-label.tsx";
import { APP_PAGES } from "./pages.tsx";
import { Source } from "./source.tsx";
import { START_PAGE } from "./start.tsx";
import {
  completeTheme,
  THEME_IDS,
  THEME_INFO,
  THEMES,
  type ThemeMode,
  type TokenSet,
} from "./theme.ts";

export { COMPONENT_DOCS } from "./docs/docs-registry.ts";
export { filterDocs } from "./filter.ts";
export { APP_PAGES } from "./pages.tsx";
export {
  completeTheme,
  THEME_IDS,
  THEME_INFO,
  THEMES,
  type ThemeMode,
  type TokenName,
  type TokenSet,
} from "./theme.ts";

export type Entry = ComponentDoc | AppPage;

/** Every page in sidebar order: the start page, the workflows, the components, then the tools. */
export const ENTRIES: readonly Entry[] = [
  START_PAGE,
  ...APP_PAGES.filter((page) => page.group === "Workflows"),
  ...COMPONENT_DOCS,
  ...APP_PAGES.filter((page) => page.group === "Tools"),
];
const GROUPS: readonly string[] = ["Start", "Workflows", ...GROUP_ORDER, "Tools"];

/** `kitty` lets the terminal pick its best route (Kitty graphics once proven); `cell` forces the cell route. */
export type Renderer = "kitty" | "cell";
const RENDERERS: readonly Renderer[] = ["kitty", "cell"];

/** What survives a restart on the other route. */
export interface ShowcaseState {
  readonly slug: string;
  readonly mode: ThemeMode;
  readonly tokens: Readonly<Record<ThemeMode, TokenSet>>;
}

/** Below this many columns the sidebar and the page take turns (the sidebar sits behind Menu). */
const COLLAPSE_BELOW = 90;
/** Below this many columns the renderer and theme switches move into the opened menu. */
const TINY_BELOW = 64;
/** Below this many columns the sidebar drops its padding so the longest names fit. */
const CRAMPED_BELOW = 26;
/** Wide enough for the longest component name with room on both sides. */
const NAV_WIDTH = "w-[28ch] shrink-0";

export interface ShowcaseProps {
  /** Where "Copy source" writes; without one it reports that copying needs a terminal. */
  clipboard?: Pick<SytuiClipboard, "write">;
  /** The environment the Terminal environment page shows; detected from the process environment without one. */
  environment?: SytuiEnvironment;
  /** Sends the Terminal environment page's test notification; without one it says it needs a terminal. */
  notify?: SytuiNotify;
  /** The `slug` of the page shown first; the first component by default. */
  initialSlug?: string;
  initialMode?: ThemeMode;
  /** The token values to start from, for both modes; the defaults otherwise. */
  initialTokens?: Readonly<Record<ThemeMode, TokenSet>>;
  /** The route the app runs on. Shown with a switch when `onRendererChange` is given. */
  renderer?: Renderer;
  /**
   * Asks the host to restart on another route with this state: the route is fixed when the
   * terminal session starts, so it cannot change inside a running app.
   */
  onRendererChange?: (next: Renderer, state: ShowcaseState) => void;
}

type PageKey = NonNullable<LinkProps["onKeyDown"]>;

function Sidebar(props: {
  docs: readonly Entry[];
  filtering: boolean;
  slug: string;
  /** The result that Enter opens while filtering. */
  picked: number;
  open: (doc: Entry) => void;
  pageKey: PageKey;
  cramped: boolean;
  className: string;
}): ReactElement {
  const list = useRef<DirectHandle>(null);
  const current = useRef<DirectHandle>(null);
  // The link to keep in view: the chosen result while filtering, else the page shown.
  const target = props.filtering ? props.docs[props.picked]?.slug : props.slug;
  // Opening a page by filter or from another page leaves its link wherever the
  // list was scrolled: bring it into view once, then leave scrolling to the reader.
  const revealKey = `${target ?? ""}\u0000${String(props.filtering)}`;
  const revealed = useRef<string | null>(null);
  const bringIntoView = (): void => {
    const view = list.current?.getRect() ?? null;
    const item = current.current?.getRect() ?? null;
    const scroll = list.current?.getScroll() ?? null;
    if (revealed.current === revealKey || view === null || item === null || scroll === null) return;
    revealed.current = revealKey;
    const margin = Math.min(3, Math.floor(view.height / 4));
    const at = item.row - view.row;
    // Only an item near an edge (or out of view) is moved, and then to the middle of the list.
    if (at < margin || at + item.height > view.height - margin) {
      list.current?.scrollTo(
        Math.max(0, scroll.offset.row + at - Math.floor((view.height - item.height) / 2)),
      );
    }
  };
  const link = (doc: Entry, mark: boolean): ReactElement => (
    <div
      key={doc.slug}
      {...(doc.slug === target ? { ref: current, onLayoutChange: bringIntoView } : {})}
      className="flex flex-col"
    >
      <Link
        {...(doc.slug === props.slug ? { "aria-current": "page" } : {})}
        onPress={() => props.open(doc)}
        onKeyDown={props.pageKey}
        className={({ isCurrent, isHovered, isFocusVisible }) =>
          `flex flex-row ${props.cramped ? "" : "px-3"} rounded-lg text-foreground ${
            isCurrent ? "bg-secondary font-bold" : ""
          } ${isHovered && !isCurrent ? "bg-muted" : ""} ${
            isFocusVisible ? "ring-2 ring-ring" : ""
          }`
        }
      >
        {`${mark ? "› " : ""}${doc.name}`}
      </Link>
    </div>
  );
  const top = props.docs[props.picked];
  const pad = props.cramped ? "" : "px-3";
  return (
    <div className={`${props.className} flex flex-row min-h-0`}>
      <ScrollPanel ref={list} contentKey="sidebar">
        <Toolbar
          orientation="vertical"
          aria-label="Components"
          className={`flex flex-col w-full ${props.cramped ? "" : "px-2"}`}
        >
          {props.filtering ? (
            props.docs.length === 0 ? (
              <span className={`text-muted-foreground ${pad}`}>No component matches.</span>
            ) : (
              <>
                <Heading level={2} className={`text-muted-foreground ${pad}`}>
                  {`Results (${String(props.docs.length)}), Enter opens ›`}
                </Heading>
                {props.docs.map((doc) => link(doc, doc === top))}
              </>
            )
          ) : (
            GROUPS.map((group) => {
              const members = props.docs.filter((doc) => doc.group === group);
              return members.length === 0 ? null : (
                <div key={group} className="flex flex-col mb-1">
                  <Heading level={2} className={`text-muted-foreground ${pad}`}>
                    {group}
                  </Heading>
                  {members.map((doc) => link(doc, false))}
                </div>
              );
            })
          )}
        </Toolbar>
      </ScrollPanel>
    </div>
  );
}

function Search({
  fieldRef,
  ...props
}: {
  query: string;
  change: (query: string) => void;
  submit: () => void;
  pageKey: PageKey;
  /** Moves the chosen result up (-1) or down (1). */
  step: (by: number) => void;
  fieldRef: RefObject<DirectHandle | null>;
  short: boolean;
}): ReactElement {
  return (
    <SearchField
      autoFocus
      aria-label="Filter components"
      value={props.query}
      onChange={props.change}
      onSubmit={props.submit}
      className="flex flex-col flex-1 min-w-0 items-center"
    >
      <div className="flex flex-col w-full max-w-[44ch]">
        <Group>
          <Icon name="search" className="text-foreground" />
          <Input
            placeholder={props.short ? "Search" : "Search components"}
            ref={fieldRef}
            onKeyDown={(event) => {
              const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
              if (by === 0) return props.pageKey(event);
              event.preventDefault();
              props.step(by);
            }}
          />
        </Group>
      </div>
    </SearchField>
  );
}

/** The footer legend, from the fullest wording that fits one line to the shortest, which wraps. */
const LEGENDS: readonly string[] = [
  "Tab moves between regions · ↑↓ in the list · Enter opens · Wheel, PgUp, PgDn scroll · Esc clears search · Copy button copies code · Ctrl+C quits",
  "Tab regions · ↑↓ list · Enter opens · Wheel/PgUp/PgDn scroll · Esc clears search · Copy · Ctrl+C quits",
  "Tab · ↑↓ list · Enter open · PgUp/PgDn scroll · Esc clear · Copy · ^C quit",
  "PgUp/PgDn scroll · Esc clear · Copy · ^C quit",
  "PgDn scroll · ^C quit",
];

/** The narrow-layout button that swaps the sidebar in; a bare glyph where the bar is cramped. */
function MenuButton(props: { cramped: boolean; toggle: () => void }): ReactElement {
  return (
    <Button
      size={props.cramped ? "small" : "default"}
      variant="secondary"
      aria-label="Menu"
      onPress={props.toggle}
    >
      {props.cramped ? <Icon name="menu" /> : <IconLabel icon="menu" label="Menu" />}
    </Button>
  );
}

/** Title, search field and appearance controls; the controls move under them in a tiny window. */
function TopBar(props: {
  columns: number;
  showNav: boolean;
  filtering: boolean;
  toggleMenu: () => void;
  search: Parameters<typeof Search>[0];
  children: ReactNode;
}): ReactElement {
  const narrow = props.columns < COLLAPSE_BELOW;
  const tiny = props.columns < TINY_BELOW;
  const cramped = props.columns < CRAMPED_BELOW;
  return (
    <>
      <div
        className={`flex flex-row items-center pt-1 mb-1 ${cramped ? "gap-1 px-1" : "gap-3 px-3"}`}
      >
        {narrow ? <MenuButton cramped={cramped} toggle={props.toggleMenu} /> : null}
        {tiny ? null : (
          <div className={`flex flex-row items-center ${narrow ? "" : `px-3 ${NAV_WIDTH}`}`}>
            <Heading level={1} className="text-foreground font-bold">
              {narrow || cramped ? "SyTUI" : "SyTUI showcase"}
            </Heading>
          </div>
        )}
        <Search {...props.search} />
        {tiny ? null : (
          <Toolbar aria-label="Appearance" className="flex flex-row items-center gap-3">
            {props.children}
          </Toolbar>
        )}
      </div>
      {tiny && props.showNav && !props.filtering ? (
        <Toolbar
          aria-label="Appearance"
          className="flex flex-row flex-wrap items-center gap-x-3 px-2 mb-1"
        >
          {props.children}
        </Toolbar>
      ) : null}
    </>
  );
}

/** The component documentation app: sidebar by group, filter field, one page per component. */
export function Showcase(props: ShowcaseProps = {}): ReactElement {
  const [slug, setSlug] = useState(props.initialSlug ?? ENTRIES[0]?.slug ?? "");
  const [mode, setMode] = useState<ThemeMode>(props.initialMode ?? "dark");
  const [tokens, setTokens] = useState(props.initialTokens ?? THEMES);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(0);
  // Counts page openings, so opening the page already shown starts it at the top again.
  const [visit, setVisit] = useState(0);
  // Below COLLAPSE_BELOW columns the sidebar replaces the page while the menu is open or a filter is typed.
  const [menuOpen, setMenuOpen] = useState(false);
  const matches = filterDocs(ENTRIES, query);
  const filtering = query.trim() !== "";
  const { columns } = useRenderContext().viewport;
  const narrow = columns < COLLAPSE_BELOW;
  const cramped = columns < CRAMPED_BELOW;
  const pageRef = useRef<DirectHandle>(null);
  const pageKey = usePageKey(pageRef);
  const searchField = useRef<DirectHandle>(null);
  // In the sidebar and on the Menu button "/" starts a search, as in a browser gallery.
  const navKey: PageKey = (event) => {
    if (event.key !== "/" || event.modifiers.length > 0) return pageKey(event);
    event.preventDefault();
    searchField.current?.focus();
  };
  const search = (next: string): void => {
    setQuery(next);
    setPicked(0);
  };
  const showNav = !narrow || menuOpen || filtering;
  const showPage = !narrow || !showNav;
  const doc = ENTRIES.find((entry) => entry.slug === slug) ?? ENTRIES[0];
  const open = (target: Entry): void => {
    setSlug(target.slug);
    setVisit((count) => count + 1);
    search("");
    setMenuOpen(false);
  };
  return (
    <ThemeProvider theme={completeTheme(tokens[mode])} mode={THEME_INFO[mode].scheme}>
      <div className="flex flex-col h-full w-full bg-background text-foreground">
        <TopBar
          columns={columns}
          showNav={showNav}
          filtering={filtering}
          toggleMenu={() => setMenuOpen(!menuOpen)}
          search={{
            query,
            change: search,
            submit: () => {
              const chosen = matches[picked];
              if (chosen !== undefined) open(chosen);
            },
            pageKey,
            step: (by) => setPicked(Math.max(0, Math.min(matches.length - 1, picked + by))),
            fieldRef: searchField,
            short: narrow,
          }}
        >
          {props.onRendererChange === undefined ? null : (
            <RendererSwitch
              renderer={drawnRenderer(props)}
              change={(next) =>
                props.onRendererChange?.(next, { slug: doc?.slug ?? slug, mode, tokens })
              }
            />
          )}
          <ThemeSelect mode={mode} setMode={setMode} />
        </TopBar>
        <div className="flex flex-row flex-1 min-h-0">
          {showNav ? (
            <Sidebar
              docs={matches}
              filtering={filtering}
              slug={doc?.slug ?? ""}
              picked={picked}
              open={open}
              pageKey={navKey}
              cramped={cramped}
              className={narrow ? "w-full" : NAV_WIDTH}
            />
          ) : null}
          {/* Hidden, not removed: the menu or a filter must not throw away what was typed on the page. */}
          <div
            className={`${showPage ? "flex" : "hidden"} flex-col flex-1 min-w-0 bg-card rounded-xl px-4 py-1 mr-2`}
          >
            <ScrollPanel
              className="items-center"
              {...(doc === undefined ? {} : { contentKey: doc.slug })}
              visit={visit}
              ref={pageRef}
            >
              <PageBody
                doc={doc}
                mode={mode}
                setMode={setMode}
                tokens={tokens}
                setTokens={setTokens}
                clipboard={props.clipboard}
                environment={props.environment}
                notify={props.notify}
                cells={props.renderer === "cell"}
                open={(target) => {
                  const next = ENTRIES.find((entry) => entry.slug === target);
                  if (next !== undefined) open(next);
                }}
              />
            </ScrollPanel>
          </div>
        </div>
        <CellsReason asked={props.renderer} environment={props.environment} />
        <Legend columns={columns} />
      </div>
    </ThemeProvider>
  );
}

/** PageUp and PageDown scroll the page from the search box and the sidebar, where they mean nothing else. */
function usePageKey(page: RefObject<DirectHandle | null>): PageKey {
  return useCallback(
    (event) => {
      const step = event.key === "PageDown" ? 1 : event.key === "PageUp" ? -1 : 0;
      const view = page.current?.getRect() ?? null;
      const scroll = page.current?.getScroll() ?? null;
      if (step === 0 || event.modifiers.length > 0 || view === null || scroll === null) {
        event.continuePropagation();
        return;
      }
      event.preventDefault();
      page.current?.scrollTo(Math.max(0, scroll.offset.row + step * Math.max(1, view.height - 1)));
    },
    [page],
  );
}

function ThemeSelect(props: { mode: ThemeMode; setMode: (mode: ThemeMode) => void }): ReactElement {
  return (
    <Select
      aria-label="Theme"
      selectedKey={props.mode}
      onSelectionChange={(key) => {
        const next = THEME_IDS.find((candidate) => candidate === key);
        if (next !== undefined) props.setMode(next);
      }}
      className="flex flex-col"
    >
      <Button variant="secondary">
        <SelectValue />
        <Icon name="chevron-down" />
      </Button>
      <Popover>
        <ListBox aria-label="Themes">
          {THEME_IDS.map((id) => (
            <ListBoxItem key={id} id={id} textValue={THEME_INFO[id].name}>
              {THEME_INFO[id].name}
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </Select>
  );
}

/** Says why pixels are not drawn when they were asked for. */
function CellsReason(props: {
  asked: Renderer | undefined;
  environment: SytuiEnvironment | undefined;
}): ReactElement | null {
  const route = props.environment?.graphics.renderer;
  if (props.asked === "cell" || route === undefined || route.value === "kitty") return null;
  return (
    <span className="whitespace-normal text-muted-foreground px-4">
      {`Drawn on cells: ${route.source}`}
    </span>
  );
}

function Legend(props: { columns: number }): ReactElement {
  return (
    <span className="whitespace-normal text-muted-foreground px-4">
      {LEGENDS.find((text) => text.length <= props.columns - 4) ?? LEGENDS.at(-1)}
    </span>
  );
}

function PageBody(props: {
  doc: Entry | undefined;
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  tokens: Readonly<Record<ThemeMode, TokenSet>>;
  setTokens: (
    update: (
      current: Readonly<Record<ThemeMode, TokenSet>>,
    ) => Readonly<Record<ThemeMode, TokenSet>>,
  ) => void;
  clipboard: ShowcaseProps["clipboard"];
  environment: ShowcaseProps["environment"];
  notify: ShowcaseProps["notify"];
  cells: boolean;
  open: (slug: string) => void;
}): ReactElement | null {
  const { doc, mode } = props;
  if (doc === undefined) return null;
  if (!("Page" in doc)) {
    return (
      <DocPage
        key={doc.slug}
        doc={doc}
        cells={props.cells}
        {...(props.clipboard === undefined ? {} : { clipboard: props.clipboard })}
      />
    );
  }
  return (
    <AppPageView
      key={doc.slug}
      page={doc}
      cells={props.cells}
      mode={mode}
      setMode={props.setMode}
      tokens={props.tokens[mode]}
      setToken={(name, value) =>
        props.setTokens((current) => ({ ...current, [mode]: { ...current[mode], [name]: value } }))
      }
      resetTokens={() => props.setTokens((current) => ({ ...current, [mode]: THEMES[mode] }))}
      clipboard={props.clipboard}
      environment={props.environment}
      notify={props.notify}
      open={props.open}
    />
  );
}

/** The route drawn, which is cells until the terminal proves graphics, whatever was asked for. */
function drawnRenderer(props: ShowcaseProps): Renderer {
  const drawn = props.environment?.graphics.renderer.value;
  if (drawn === undefined) return props.renderer ?? "kitty";
  return drawn === "kitty" ? "kitty" : "cell";
}

function RendererSwitch(props: {
  renderer: Renderer;
  change: (next: Renderer) => void;
}): ReactElement {
  return (
    <ToggleButtonGroup
      aria-label="Renderer"
      disallowEmptySelection
      selectedKeys={[props.renderer]}
      onSelectionChange={(keys) => {
        const next = RENDERERS.find((candidate) => keys.has(candidate));
        if (next !== undefined && next !== props.renderer) props.change(next);
      }}
    >
      {RENDERERS.map((candidate) => (
        <ToggleButton key={candidate} id={candidate}>
          {candidate}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

function AppPageView(props: AppPageProps & { page: AppPage; cells: boolean }): ReactElement {
  const { page, cells, ...rest } = props;
  return (
    <div
      className="flex flex-col gap-1 w-full max-w-[112ch] pr-2"
      {...ROLE.document}
      aria-label={page.name}
    >
      <div className="flex flex-col">
        <Heading level={1} className={`text-foreground font-bold ${cells ? "" : "text-3xl"}`}>
          {page.name}
        </Heading>
        <Text className="whitespace-normal text-muted-foreground">{page.description}</Text>
      </div>
      <page.Page {...rest} />
      {page.file === undefined ? null : (
        <Source file={page.file} name={page.name} clipboard={rest.clipboard} />
      )}
    </div>
  );
}

function RunningShowcase(props: ShowcaseProps): ReactElement {
  const app = useApp();
  return (
    <Showcase
      {...props}
      clipboard={useClipboard()}
      environment={useEnvironment()}
      notify={useNotify()}
      onRendererChange={(next, state) => {
        props.onRendererChange?.(next, state);
        app.exit();
      }}
    />
  );
}

/**
 * Start the showcase on the terminal; resolves when the app exits. The renderer switch restarts
 * it on the other route (the route is chosen when the terminal session starts) with the same page, mode and tokens.
 */
export async function runShowcase(
  props: ShowcaseProps = {},
): ReturnType<ReturnType<typeof run>["waitUntilExit"]> {
  const original = process.env.SYTUI_RENDERER;
  let current: ShowcaseProps = { renderer: original === "cell" ? "cell" : "kitty", ...props };
  try {
    for (;;) {
      let restart: { renderer: Renderer; state: ShowcaseState } | undefined;
      if (current.renderer === "cell") process.env.SYTUI_RENDERER = "cell";
      else if (original === "cell") delete process.env.SYTUI_RENDERER;
      const receipt = await run(
        <RunningShowcase
          {...current}
          onRendererChange={(renderer, state) => {
            restart = { renderer, state };
          }}
        />,
        { tailwind: { theme: componentThemeCss() } },
      ).waitUntilExit();
      // Ctrl+C read while the session was closing for the restart still means quit.
      if (restart === undefined || receipt.signal !== null) return receipt;
      current = {
        renderer: restart.renderer,
        initialSlug: restart.state.slug,
        initialMode: restart.state.mode,
        initialTokens: restart.state.tokens,
      };
    }
  } finally {
    if (original === undefined) delete process.env.SYTUI_RENDERER;
    else process.env.SYTUI_RENDERER = original;
  }
}
