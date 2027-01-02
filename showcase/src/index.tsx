import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { COMPONENT_DOCS } from "./docs/docs-registry.ts";
import {
  ScrollPanel,
  ThemeProvider,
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
} from "@synthryn/sytui";
import { isLow, pageWidth, type AppPage, type AppPageProps } from "./app-page.ts";
import { LookContext, QuietScroll, ROLE, Segments, useLook } from "./chrome.tsx";
import { filterDocs } from "./filter.ts";
import { DocPage, PageHead, PageTabs } from "./page.tsx";
import { APP_PAGES } from "./pages.tsx";
import {
  Footer,
  placeOf,
  Search,
  Sidebar,
  SIDEBAR_FROM,
  PlaceNav,
  ThemeSelect,
  TopBar,
  type Entry,
  type PageKey,
  type Place,
} from "./shell.tsx";
import { Source } from "./source.tsx";
import { START_PAGE } from "./start.tsx";
import { completeTheme, THEME_INFO, THEMES, type ThemeMode, type TokenSet } from "./theme.ts";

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

export type { Entry } from "./shell.tsx";

/** Every page in sidebar order: the start page, the workflows, the components, then the tools. */
export const ENTRIES: readonly Entry[] = [
  START_PAGE,
  ...APP_PAGES.filter((page) => page.group === "Workflows"),
  ...COMPONENT_DOCS,
  ...APP_PAGES.filter((page) => page.group === "Tools"),
];
/** `kitty` lets the terminal pick its best route (Kitty graphics once proven); `cell` forces the cell route. */
export type Renderer = "kitty" | "cell";
const RENDERERS: readonly { readonly id: Renderer; readonly label: string }[] = [
  { id: "kitty", label: "Pixels" },
  { id: "cell", label: "Cells" },
];

/** What survives a restart on the other route. */
export interface ShowcaseState {
  readonly slug: string;
  readonly mode: ThemeMode;
  readonly tokens: Readonly<Record<ThemeMode, TokenSet>>;
}

export interface ShowcaseProps {
  /** Where "Copy source" writes; without one it reports that copying needs a terminal. */
  clipboard?: Pick<SytuiClipboard, "write">;
  /** The environment the Terminal environment page shows; detected from the process environment without one. */
  environment?: SytuiEnvironment;
  /** Sends the Terminal environment page's test notification; without one it says it needs a terminal. */
  notify?: SytuiNotify;
  /** The `slug` of the page shown first; the start page by default. */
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

/** The sidebar; in a narrow window it is the menu, which also holds what left the top bar. */
function SiteMenu({
  slug,
  open,
  place,
  go,
  navKey,
  theme,
  narrow,
  tools,
}: {
  slug: string;
  open: (target: Entry) => void;
  place: Place;
  go: (target: Place) => void;
  navKey: PageKey;
  theme: ComponentProps<typeof Sidebar>["theme"];
  narrow: boolean;
  tools: readonly ReactNode[];
}): ReactElement {
  const head = (
    <div className="flex flex-col gap-4">
      <PlaceNav place={place} go={go} onKeyDown={navKey} vertical />
      {tools.length === 0 ? null : (
        <div className="flex flex-row items-center gap-[2ch] px-2">
          {tools.map((tool, at) => (
            <Fragment key={at}>{tool}</Fragment>
          ))}
        </div>
      )}
    </div>
  );
  return (
    <Sidebar
      entries={COMPONENT_DOCS}
      slug={slug}
      open={open}
      onKeyDown={navKey}
      theme={theme}
      {...(narrow ? { head } : {})}
    />
  );
}

/** Which page is open, what is typed in the search box, and the keys that move between them. */
function useNavigation(initialSlug: string | undefined) {
  const [slug, setSlug] = useState(initialSlug ?? ENTRIES[0]?.slug ?? "");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(0);
  // Counts page openings, so opening the page already shown starts it at the top again.
  const [visit, setVisit] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const matches = query.trim() === "" ? [] : filterDocs(ENTRIES, query);
  const doc = ENTRIES.find((entry) => entry.slug === slug) ?? ENTRIES[0];
  const pageRef = useRef<DirectHandle>(null);
  const pageKey = usePageKey(pageRef);
  const searchField = useRef<DirectHandle>(null);
  const search = (next: string): void => {
    setQuery(next);
    setPicked(0);
  };
  // On the bar and in the lists a letter starts a search with it, "/" an empty one.
  const navKey: PageKey = (event) => {
    if (event.modifiers.some((name) => name !== "shift") || !/^[a-z/]$/iu.test(event.key))
      return pageKey(event);
    event.preventDefault();
    search(event.key === "/" ? "" : event.key);
    searchField.current?.focus();
  };
  const open = (target: Entry): void => {
    setSlug(target.slug);
    setVisit((count) => count + 1);
    search("");
    setMenuOpen(false);
  };
  const openSlug = (target: string): void => {
    const next = ENTRIES.find((entry) => entry.slug === target);
    if (next !== undefined) open(next);
  };
  const go = (target: Place): void => {
    const first = ENTRIES.find((entry) => placeOf(entry) === target);
    if (first !== undefined) open(first);
  };
  // "/" with the focus on a control of the page; a text field keeps the character it was typed.
  const slashKey = (event: {
    readonly key: string;
    readonly modifiers: readonly string[];
    readonly target: { readonly kind: string };
    preventDefault: () => void;
  }): void => {
    if (event.key !== "/" || event.modifiers.some((name) => name !== "shift")) return;
    if (event.target.kind === "input" || event.target.kind === "textarea") return;
    event.preventDefault();
    search("");
    searchField.current?.focus();
  };
  return {
    slashKey,
    doc,
    slug,
    query,
    picked,
    setPicked,
    matches,
    search,
    visit,
    menuOpen,
    setMenuOpen,
    pageRef,
    pageKey,
    searchField,
    navKey,
    open,
    openSlug,
    go,
  };
}

/** The choice of renderer, for a host that can change it. */
function rendererSwitch(
  props: ShowcaseProps,
  at: { slug: string; mode: ThemeMode; tokens: typeof THEMES },
): ReactElement | null {
  return props.onRendererChange === undefined ? null : (
    <Segments
      label="Renderer"
      choices={RENDERERS}
      value={drawnRenderer(props)}
      onChange={(next) => props.onRendererChange?.(next === "cell" ? "cell" : "kitty", at)}
    />
  );
}

/** The component library's own pages: an overview, every component, whole screens, and tools. */
export function Showcase(props: ShowcaseProps = {}): ReactElement {
  const [mode, setMode] = useState<ThemeMode>(props.initialMode ?? "dark");
  const [tokens, setTokens] = useState(props.initialTokens ?? THEMES);
  const { columns, rows } = useRenderContext().viewport;
  const {
    doc,
    slug,
    query,
    picked,
    setPicked,
    matches,
    search,
    visit,
    menuOpen,
    setMenuOpen,
    pageRef,
    pageKey,
    searchField,
    navKey,
    slashKey,
    open,
    openSlug,
    go,
  } = useNavigation(props.initialSlug);
  const place = placeOf(doc);
  const wide = columns >= SIDEBAR_FROM;
  const theme = completeTheme(tokens[mode]);
  const route = rendererSwitch(props, { slug: doc?.slug ?? slug, mode, tokens });
  const themeSelect = <ThemeSelect mode={mode} setMode={setMode} />;
  const showMenu = !wide && menuOpen;
  return (
    <ThemeProvider theme={theme} mode={THEME_INFO[mode].scheme}>
      <LookContext.Provider
        value={{ pixels: drawnRenderer(props) === "kitty", width: columns - 6 }}
      >
        <div className="flex flex-col h-full w-full bg-background text-foreground">
          <TopBar
            columns={columns}
            rows={rows}
            place={place}
            go={go}
            navKey={navKey}
            toggleMenu={wide ? undefined : () => setMenuOpen(!menuOpen)}
            search={
              <Search
                query={query}
                results={matches}
                picked={picked}
                change={search}
                open={open}
                onKeyDown={pageKey}
                step={(by) => setPicked(Math.max(0, Math.min(matches.length - 1, picked + by)))}
                fieldRef={searchField}
                className={
                  columns < 72 ? "flex-1 min-w-0" : columns < 124 ? "w-[20ch]" : "w-[30ch]"
                }
              />
            }
            route={route}
            theme={themeSelect}
          />
          <div className="flex flex-row flex-1 min-h-0">
            {(wide && place === "Components") || showMenu ? (
              <SiteMenu
                slug={doc?.slug ?? ""}
                open={open}
                place={place}
                go={go}
                navKey={navKey}
                theme={theme}
                narrow={showMenu}
                tools={columns < 72 ? [themeSelect, route] : []}
              />
            ) : null}
            {/* Hidden, not removed: the menu must not throw away what was typed on the page. */}
            <div
              className={`${showMenu ? "hidden" : "flex"} flex-col flex-1 min-w-0`}
              onKeyDown={slashKey}
            >
              <QuietScroll
                theme={theme}
                thumb={theme["--color-secondary"] ?? ""}
                renderPanel={(children) => (
                  <ScrollPanel
                    className="items-center"
                    {...(doc === undefined ? {} : { contentKey: doc.slug })}
                    visit={visit}
                    ref={pageRef}
                  >
                    {children}
                  </ScrollPanel>
                )}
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
                  open={openSlug}
                />
              </QuietScroll>
            </div>
          </div>
          <Footer
            columns={columns}
            rows={rows}
            environment={props.environment}
            route={route}
            reason={cellsReason(props)}
          />
        </div>
      </LookContext.Provider>
    </ThemeProvider>
  );
}

/** PageUp and PageDown scroll the page from the search box and the sidebar, where they mean nothing else. */
function usePageKey(page: RefObject<DirectHandle | null>): PageKey {
  return useCallback(
    (event) => {
      const step = event.key === "PageDown" ? 1 : event.key === "PageUp" ? -1 : 0;
      if (step === 0 || event.modifiers.length > 0) return event.continuePropagation();
      const view = page.current?.getRect() ?? null;
      const scroll = page.current?.getScroll() ?? null;
      if (view === null || scroll === null) return event.continuePropagation();
      event.preventDefault();
      page.current?.scrollTo(Math.max(0, scroll.offset.row + step * Math.max(1, view.height - 1)));
    },
    [page],
  );
}

/** Says why pixels are not drawn when they were asked for. */
function cellsReason(props: ShowcaseProps): string | null {
  const route = props.environment?.graphics.renderer;
  if (props.renderer === "cell" || route === undefined || route.value === "kitty") return null;
  return "This terminal cannot show pictures";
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
  open: (slug: string) => void;
}): ReactElement | null {
  const { doc, mode } = props;
  if (doc === undefined) return null;
  if (!("Page" in doc)) {
    return <DocPage key={doc.slug} doc={doc} clipboard={props.clipboard} />;
  }
  return (
    <AppPageView
      key={doc.slug}
      page={doc}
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

function AppPageView(props: AppPageProps & { page: AppPage }): ReactElement {
  const { page, ...rest } = props;
  const look = useLook();
  const { columns, rows } = useRenderContext().viewport;
  const width = pageWidth(columns);
  const siblings = APP_PAGES.filter((entry) => entry.group === page.group);
  return (
    <LookContext.Provider value={{ ...look, width }}>
      <div
        className="flex flex-col gap-4 py-4"
        style={{ width: `${String(width)}ch` }}
        {...ROLE.document}
        aria-label={page.name}
      >
        {page.group === "Start" ? null : (
          <>
            <PageHead title={page.name} description={isLow(rows) ? "" : page.description} />
            <PageTabs
              label="Pages"
              tabs={siblings.map((entry) => ({ id: entry.slug, label: entry.name }))}
              value={page.slug}
              onChange={rest.open}
            />
          </>
        )}
        <page.Page {...rest} />
        {page.file === undefined ? null : (
          <Source file={page.file} name={page.name} clipboard={rest.clipboard} />
        )}
      </div>
    </LookContext.Provider>
  );
}

type DetectedRenderer = SytuiEnvironment["graphics"]["renderer"];

const PROOF_WITHIN_MS = 1500;

/**
 * True until the terminal has answered whether it draws pixels. A page with a hundred live controls
 * can take the process longer than the library waits for that answer; drawn first, it would leave
 * the whole session on cells, laid out for pixels.
 *
 * The first answer counts for good. The library takes it back for a moment with every key and wheel
 * report, which could hold another one, and a page taken away for that would lose what it was sent.
 */
function useIsStarting(renderer: DetectedRenderer, asked: Renderer | undefined): boolean {
  const [started, setStarted] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setStarted(true), PROOF_WITHIN_MS);
    return () => clearTimeout(timer);
  }, []);
  const answered =
    asked === "cell" || renderer.value === "cell" || renderer.confidence === "observed";
  if (answered && !started) setStarted(true);
  return !answered && !started;
}

/** Holds the page back while the terminal has not answered; its own wait never draws the page again. */
export function AfterProof(props: {
  readonly asked: Renderer | undefined;
  readonly renderer: DetectedRenderer;
  readonly children: ReactElement;
}): ReactElement {
  const starting = useIsStarting(props.renderer, props.asked);
  return starting ? (
    <div className="h-full w-full text-muted-foreground">Starting the showcase…</div>
  ) : (
    props.children
  );
}

function RunningShowcase(props: ShowcaseProps): ReactElement {
  const app = useApp();
  const environment = useEnvironment();
  const clipboard = useClipboard();
  const notify = useNotify();
  return (
    <AfterProof asked={props.renderer} renderer={environment.graphics.renderer}>
      <Showcase
        {...props}
        clipboard={clipboard}
        environment={environment}
        notify={notify}
        onRendererChange={(next, state) => {
          props.onRendererChange?.(next, state);
          app.exit();
        }}
      />
    </AfterProof>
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
