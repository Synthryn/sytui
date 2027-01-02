import { devRoot } from "./react/dev-root.ts";
import { environmentValue } from "./env/env.ts";
import { observeRejection } from "./runtime/promise-observation.ts";
import { inspect } from "node:util";
import { createElement, isValidElement, type ReactNode, StrictMode } from "react";
import { resolveTheme } from "./core/style-theme.ts";
import type { StyleTheme } from "./core/style-types.ts";
import { NativeMutationTransactionAllocator } from "./host/native-motion-transaction.ts";
import { UIActionRegistry, type SliceHandle } from "./jsx/index.ts";
import {
  type DirectFocusHost,
  createDirectRoot,
  type AppServices,
  type DirectRoot,
  type ReactRootCommittedObserver,
} from "./react/index.ts";
import { createComponentScheme } from "./component-scheme.ts";
import { ThemeColorContext } from "./theme-provider/theme-colors.ts";
import { classLists, createClassPolicy, type RefusedClass } from "./react/direct/classes.ts";
import type { DirectInstance } from "./react/direct/contract.ts";
import { isInlineTag } from "./react/direct/html.ts";
import {
  createDirectEnvironment,
  type DirectEnvironmentOptions,
} from "./react/direct/environment.ts";
import { DirectFramePublisher } from "./direct-frame-publisher.ts";

import { DirectFrameSignals, createDirectFrameSource } from "./direct-frame-source.ts";
import { createDirectEvents } from "./direct-events.ts";
import { FocusHostContext } from "./direct-focus.ts";
import { createInputNotice } from "./input-notice.ts";
import type { DirectInputHooks } from "./direct-event-types.ts";
import type { ScrollFeel } from "./direct-scroll.ts";
import { createDirectInteractionGraph } from "./direct-interaction-graph.ts";
import { leftOutOfTabOrder, namedByAria } from "./direct-interaction-props.ts";
import { SytuiAppError } from "./errors.ts";
import type { SytuiRenderRoot } from "./facade-types.ts";
import type { SytuiActionHandlers } from "./input-binding.ts";
import type { DirectHostBindings, FrameSource } from "./host-source.ts";
import { runExitSaves } from "./core/exit-saves.ts";
import { logEvent } from "./core/logging.ts";
import { errorText, handlerErrorReporter } from "./handler-errors.ts";
import { containHandlerErrors } from "./runtime/handler-result.ts";
import type { TextSelectionStep } from "./controllers/text-selection-source.ts";
import type { HandlerErrorReporter } from "./runtime/handler-error-reporter.ts";
import { assertThemeTokens } from "./theme-diagnostics.ts";

import {
  createTailwindCompiler,
  type TailwindCompiler,
  type AppTailwindOptions,
  type TailwindCompilerOptions,
} from "./tailwind/compiler.ts";
import { encodeProgramRecord, type ProgramRecord } from "./tailwind/contract.ts";
import { defaultTailwindCompiler, withComponentTheme } from "./tailwind/default-compiler.ts";
import {
  createThemeScopeHost,
  type SpacingDensity,
  ThemeScopeHostContext,
} from "./theme-provider/index.ts";
import { appThemeVariables } from "./theme-provider/app-theme.ts";
import { normalizeThemeVariables } from "./theme-provider/scope-host.ts";
import { parseCss } from "./runtime/css-parse.ts";
import type { Declaration } from "postcss";
import {
  dropBrokenTokens,
  readWebStylesheet,
  type WebStylesheet,
} from "./theme-provider/web-stylesheet.ts";
import {
  FrameProfiler,
  profileEvents,
  profiledTree,
  type ResolvedProfile,
} from "./profile/index.ts";
import type { WebRewrite } from "./react/direct/web-preset.ts";

export interface DirectAppAssemblyOptions {
  /** `run`'s `actions`: a registry the application owns or a handler map. */
  readonly actions?: SytuiActionHandlers | UIActionRegistry;
  readonly app?: AppServices;
  readonly strictUtilities?: boolean;
  /**
   * The application's own `@theme` and custom variants. Its compiler is built asynchronously, so
   * the first render waits for `ready`; without it the default-theme compiler serves synchronously.
   */
  readonly tailwind?: AppTailwindOptions;
  readonly sessionGeneration?: bigint;
  readonly onCommitted?: ReactRootCommittedObserver;
  /** When omitted, no profiler, `Profiler` or timer exists. */
  readonly profile?: ResolvedProfile;
  /** Wheel acceleration and gliding; the defaults suit a terminal, tests inject a clock. */
  readonly scrollFeel?: ScrollFeel;
  /** The clock click counts read; tests inject one. */
  readonly clickClock?: () => number;
  /** Fit the native root to its content height, with the viewport rows as the cap (inline footer). */
  readonly fitHeight?: boolean;
  /** Told of what event handlers throw or reject with. */
  readonly onError?: (error: unknown) => void;
  /** Lets a handler error propagate as an unhandled error. */
  readonly strictHandlers?: boolean;
  /** `run`'s `openLinks`; default true. */
  readonly openLinks?: boolean;
  /** `run`'s `density`: the root scope's `--density`. */
  readonly density?: SpacingDensity;
  /** `run`'s `theme`: declared as `--color-*` tokens at the root scope. */
  readonly theme?: StyleTheme;
}

/** The React root, its interaction graph and events, and the frame source that drives them. */
export interface DirectAppAssembly {
  readonly root: DirectRoot;
  readonly events: DirectInputHooks;

  /** The registry the host dispatches commands against. */
  readonly actionRegistry: UIActionRegistry;
  /** The frame source and render root the host drives instead of lowering a `UIElement` tree. */
  readonly source: FrameSource<null>;
  readonly renderRoot: SytuiRenderRoot;
  /** Present only when profiling is on. */
  readonly profiler: FrameProfiler | undefined;
  /** Takes what an author's handler threw; absent under `strictHandlers`. */
  readonly onHandlerError: HandlerErrorReporter | undefined;
  /** Whether the element of this accessibility node was left out of the Tab order on purpose. */
  readonly leftOutOfTabOrder: (nodeId: string) => boolean;
  /** Whether that element carries `aria-label` or `aria-labelledby`. */
  readonly namedByAria: (nodeId: string) => boolean;
  /** Settles once the application's Tailwind compiler exists; trees rendered before it wait for it. */
  readonly ready: Promise<void>;
  /** `surround` adds the providers of the caller around the application's element. */
  readonly render: (element: ReactNode, surround?: (app: ReactNode) => ReactNode) => void;
  /** Ends the React tree and releases every command; idempotent. */
  readonly unmount: () => void;
}

function logFields(
  fields: Readonly<Record<string, unknown>>,
): Record<string, string | number | boolean | null> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
        ? value
        : inspect(value),
    ]),
  );
}

function renderFailure(code: string, remedy: string): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_APP_RENDER_FAILURE",
    message: code,
    remedy,
  });
}

function environmentOptions(options: DirectAppAssemblyOptions): DirectEnvironmentOptions {
  return {
    ...(options.actions instanceof UIActionRegistry
      ? { actionRegistry: options.actions }
      : options.actions === undefined
        ? {}
        : { actions: options.actions }),
    ...(options.app === undefined ? {} : { app: options.app }),
    ...(options.openLinks === undefined ? {} : { openLinks: options.openLinks }),
  };
}

const ignoreFocusRequest = (): void => {};

/** The running host the source learns about late: its focus, presentation inputs and the interaction graph over them. */
function createHostLink(onHandlerError: HandlerErrorReporter | undefined) {
  let host: DirectHostBindings | null = null;
  const focusedNode = (): bigint | null => host?.focusedNode() ?? null;
  const defaultFocusTarget = (): bigint | null => host?.defaultFocusTarget() ?? null;
  const isInputBound = (node: bigint): boolean => host?.isInputBound(node) ?? false;
  const caretAt: DirectHostBindings["caretAt"] = (node, column, row, value) =>
    host?.caretAt(node, column, row, value) ?? null;
  const hitAt: DirectHostBindings["hitAt"] = (column, row) => host?.hitAt(column, row) ?? null;
  const nodeAt = (column: number, row: number): bigint | null => hitAt(column, row)?.node ?? null;
  const style = (): ReturnType<DirectHostBindings["style"]> => {
    if (host === null) throw new TypeError("the direct source is not bound to a running host");
    return host.style();
  };
  const ascii = (): boolean => host?.style().styleEnvironment?.ascii === true;
  let wake = ignoreFocusRequest;
  const graph = createDirectInteractionGraph({
    focusedNode,
    onFocusRequest: () => wake(),
    requestFocus: (node, atMount) => {
      if (host === null) throw new TypeError("this host does not accept focus requests");
      host.focus(node, atMount);
    },
    releaseFocus: () => host?.blur(),
    ...(onHandlerError === undefined ? {} : { onHandlerError }),
  });
  return {
    focusedNode,
    defaultFocusTarget,
    isInputBound,
    caretAt,
    hitAt,
    nodeAt,
    style,
    ascii,
    graph,
    /** Late: the frame signal is built after the graph. */
    onFocusRequest: (next: () => void): void => {
      wake = next;
    },
    bind: (next: DirectHostBindings): void => {
      host = next;
    },
  };
}

function assertStyleTheme({
  theme,
  styleEnvironment,
}: ReturnType<DirectHostBindings["style"]>): void {
  const themed = resolveTheme(theme, styleEnvironment);
  if (!themed.ok) throw renderFailure(themed.error.code, themed.error.remedy);
  assertThemeTokens(themed.value);
}

function createDirectClassPolicy(
  compiler: TailwindCompiler,
  strict: boolean | undefined,
  requestFrame: () => void,
  declareVariables: (names: readonly string[]) => void,
): ReturnType<typeof createClassPolicy> {
  return createClassPolicy({
    compiler,
    declareVariables,
    encode: encodeProgramRecord,
    requestFrame,
    ...(strict === undefined ? {} : { strict }),
    log: (event, fields) => logEvent("warn", event, logFields({ ...fields, className: null })),
  });
}

/**
 * The compiler the class policy delegates to: the shared default-theme one or the application's
 * own, built on first `ready()`. A tree held back before then renders when it lands.
 */
function createCompilerSlot(tailwind: TailwindCompilerOptions | undefined) {
  let current: TailwindCompiler | undefined;
  let building: Promise<void> | undefined;
  const listeners = new Set<() => void>();
  const active = (): TailwindCompiler => {
    if (current === undefined) throw new Error("the Tailwind compiler is not ready yet");
    return current;
  };
  const compiler: TailwindCompiler = {
    compileClasses: (source) => active().compileClasses(source),
    prime: (sources) => active().prime(sources),
    compileInline: (source) => active().compileInline(source),
    themeVariables: (names) => active().themeVariables(names),
    retain: (source) => active().retain(source),
    release: (source) => active().release(source),
    takeRetired: () => active().takeRetired(),
    onChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get css() {
      return active().css;
    },
    get stylesheet() {
      return active().stylesheet;
    },
    get stats() {
      return active().stats;
    },
  };
  let stopped = false;
  let unsubscribe: (() => void) | undefined;
  return {
    compiler,
    /** The default compiler outlives the app: it stops telling the app of changes. */
    stop: (): void => {
      stopped = true;
      unsubscribe?.();
    },
    isReady: () => current !== undefined,
    ready: (): Promise<void> => {
      if (building === undefined) {
        building = (async (): Promise<void> => {
          current =
            tailwind === undefined
              ? await defaultTailwindCompiler()
              : await createTailwindCompiler(withComponentTheme(tailwind));
          if (stopped) return;
          unsubscribe = current.onChange(() => {
            for (const listener of listeners) listener();
          });
        })();
        // The failure surfaces where `start` awaits it, not as an unhandled rejection.
        observeRejection(building);
      }
      return building;
    },
  };
}

/** Takes the React tree down once. A closing app, signalled or not, passes through here. */
function createUnmount(parts: {
  readonly renderer: ReturnType<typeof createDeferredRenderer>;
  readonly signals: { readonly listeners: { clear(): void } };
  readonly root: { unmount(): void; release(): void };
  readonly env: { dispose(): void };
  readonly compilers: { stop(): void };
}): () => void {
  let unmounted = false;
  return (): void => {
    if (unmounted) return;
    unmounted = true;
    parts.renderer.stop();
    parts.signals.listeners.clear();
    try {
      parts.root.unmount();
    } finally {
      parts.root.release();
      parts.env.dispose();
      parts.compilers.stop();
      runExitSaves();
    }
  };
}

/**
 * One direct React root wired for a running application: shared node and transaction
 * ids, the unsupported-class policy, the interaction graph and events, and
 * the frame source and render root that carry its commits to the native session.
 */
/** Node handles never repeat within one application. */
function createNodeAllocator(): { next(): SliceHandle } {
  let nextNode = 1n;
  return {
    next: (): SliceHandle => ({
      session: 1n,
      node: nextNode++,
      generation: 1n,
    }),
  };
}

/** What the events read of the host link. */
interface EventsHost {
  readonly graph: Parameters<typeof createDirectEvents>[0]["graph"];
  readonly isInputBound: (node: bigint) => boolean;
  readonly caretAt: DirectHostBindings["caretAt"];
  readonly hitAt: DirectHostBindings["hitAt"];
  readonly nodeAt: (column: number, row: number) => bigint | null;
  readonly style: DirectHostBindings["style"];
}

/** The input hooks of one root, with the profiler outermost when profiling. */
function assemblyEvents(
  env: ReturnType<typeof createDirectEnvironment>,
  root: ReturnType<typeof createDirectRoot>,
  requestFrame: () => void,
  profiler: FrameProfiler | undefined,
  { graph, isInputBound, caretAt, hitAt, nodeAt }: EventsHost,
  { scrollFeel, clickClock, app, openLinks = true }: DirectAppAssemblyOptions,
  onHandlerError: HandlerErrorReporter | undefined,
  notify: (message: string) => void,
): DirectInputHooks {
  const onReply = app?.onTerminalReply;
  const events = createDirectEvents({
    graph,
    isInputBound,
    caretAt,
    hitAt,
    nodeAt,
    openLinks,
    ...(clickClock === undefined ? {} : { now: clickClock }),
    batch: (run) =>
      env.flushSync(
        onHandlerError === undefined ? run : () => containHandlerErrors(run, onHandlerError),
      ),
    setInputValue: (instance, value) => root.setInputValue(instance, value),
    setInputCaret: (instance, caret) => root.setInputCaret(instance, caret),
    subscribeCommits: (listener) => root.subscribe(listener),
    onStyleNodes: requestFrame,
    scrollTo: (instance, offset, axis) => {
      root.scrollTo(instance, offset, axis);
      requestFrame();
    },
    requestFrame,
    notify,
    ...(scrollFeel === undefined ? {} : { scrollFeel }),
    ...(onReply === undefined ? {} : { onReply }),
    ...(app?.chordPending === undefined ? {} : { chordPending: app.chordPending }),
  });
  return profiler === undefined ? events : profileEvents(events, profiler);
}

/**
 * React double-invokes effects on the first mount only when StrictMode is outermost, and the
 * framework's providers surround the app: an app that is `<StrictMode>` at the top gets it there.
 */
const isStrictRoot = (element: ReactNode): boolean =>
  isValidElement(element) && element.type === StrictMode;

/** Renders trees once the compiler exists and the host's first frame has named the viewport. */
function createDeferredRenderer({
  env,
  root,
  graph,
  theme,
  profiler,
  compilers,
}: {
  readonly env: ReturnType<typeof createDirectEnvironment>;
  readonly root: ReturnType<typeof createDirectRoot>;
  readonly graph: DirectFocusHost;
  readonly theme: ReturnType<typeof themeScopesOn>;
  readonly profiler: FrameProfiler | undefined;
  readonly compilers: ReturnType<typeof createCompilerSlot>;
}) {
  const held: { readonly element: ReactNode; readonly strict: boolean }[] = [];
  // Components first render against the host's real viewport, so nothing renders before the first frame's context.
  let viewportKnown = false;
  let stopped = false;
  const renderNow = ({ element, strict }: (typeof held)[number]): void =>
    env.store.runRender("eager", () => {
      // Under `sytui dev` a throw shows on screen instead of ending the app.
      const shownElement = environmentValue("SYTUI_DEV") === "1" ? devRoot(element) : element;
      const themed = createElement(
        ThemeScopeHostContext.Provider,
        { value: theme.host },
        createElement(ThemeColorContext.Provider, { value: theme.scheme }, shownElement),
      );
      const tree = createElement(FocusHostContext.Provider, { value: graph }, env.wrap(themed));
      const shown = profiler === undefined ? tree : profiledTree(tree, profiler, root);
      root.render(strict ? createElement(StrictMode, null, shown) : shown);
    });
  const renderHeld = (): void => {
    if (!viewportKnown || !compilers.isReady()) return;
    const waiting = held.pop();
    if (waiting !== undefined && !stopped) renderNow(waiting);
  };
  const ready = (async (): Promise<void> => {
    await compilers.ready();
    renderHeld();
  })();
  return {
    ready,
    render: (element: ReactNode, strict: boolean): void => {
      // The latest element before the compiler and viewport exist wins.
      if (compilers.isReady() && viewportKnown) renderNow({ element, strict });
      else held[0] = { element, strict };
    },
    onContext: (): void => {
      viewportKnown = true;
      renderHeld();
    },
    stop: (): void => {
      stopped = true;
    },
  };
}

/** The app's theme scopes: the scheme that fills them and the host `ThemeProvider` declares on. */
function themeScopesOn(...parts: Parameters<typeof componentSchemeOn>) {
  const scheme = componentSchemeOn(...parts);
  return { scheme, host: createThemeScopeHost(scheme) };
}

function componentSchemeOn(
  root: DirectRoot,
  { density, theme }: DirectAppAssemblyOptions,
  { sheet, source, mapped }: ReturnType<typeof themedOptions>,
  compiler: TailwindCompiler,
): ReturnType<typeof createComponentScheme> {
  return createComponentScheme(
    source,
    {
      set: (scopeId, parentScopeId, variables) =>
        root.setThemeScope(scopeId, parentScopeId, variables),
      remove: (scopeId) => root.removeThemeScope(scopeId),
    },
    density === undefined ? {} : { "--density": density },
    (scheme) => ({
      ...mapped,
      ...sheet?.light,
      ...(scheme === "dark" ? sheet?.dark : {}),
      ...(theme === undefined ? {} : appThemeVariables(theme, scheme)),
    }),
    (names) => compiler.themeVariables(names),
  );
}

/** The compiler options with the theme source made safe to compile. */
function themedOptions(tailwind: TailwindCompilerOptions | undefined): Readonly<{
  options: TailwindCompilerOptions | undefined;
  sheet: WebStylesheet | null;
  source: string;
  /** What `@theme` sets that no class reads, so the root scope declares it; `:root` comes first. */
  mapped: Readonly<Record<string, string>>;
}> {
  const theme = tailwind?.theme;
  if (theme === undefined) return { options: tailwind, sheet: null, source: "", mapped: {} };
  const { sheet, css } = readThemeSource(theme);
  const options = css === theme ? tailwind : { ...tailwind, theme: css };
  return { options, sheet, source: sheet === null ? css : theme, mapped: readDensity(theme) };
}

/** Refuses a `--density` that names no rounding, wherever `theme` sets it; returns `@theme`'s. */
function readDensity(theme: string): Readonly<Record<string, string>> {
  const mapped: Record<string, string> = {};
  const declared: Declaration[] = [];
  // Not thrown from inside the walk: postcss writes on an error passing through it.
  parseCss(theme).walkDecls("--density", (declaration) => {
    declared.push(declaration);
  });
  for (const declaration of declared) {
    const { parent } = declaration;
    const value = declaration.value.trim();
    try {
      normalizeThemeVariables({ "--density": value });
    } catch (cause: unknown) {
      throw new SytuiAppError({
        code: "SYTUI_THEME_INVALID",
        message: `tailwind.theme: ${cause instanceof Error ? cause.message : String(cause)}`,
        remedy: 'set --density to "floor", "nearest" or "up"',
      });
    }
    if (parent?.type === "atrule" && "name" in parent && parent.name === "theme") {
      mapped["--density"] = value;
    }
  }
  return mapped;
}

/** A syntax error in the theme text names the setting and the place, without postcss's colour codes. */
function readThemeSource(theme: string): { sheet: WebStylesheet | null; css: string } {
  try {
    const sheet = readWebStylesheet(theme);
    // A web stylesheet drops its own broken mappings; a plain `@theme` source is checked here.
    return { sheet, css: sheet?.css ?? dropBrokenTokens(theme) };
  } catch (cause: unknown) {
    if (!(cause instanceof Error) || cause.name !== "CssSyntaxError") throw cause;
    const reason: unknown = Reflect.get(cause, "reason");
    const line: unknown = Reflect.get(cause, "line");
    const column: unknown = Reflect.get(cause, "column");
    throw new SytuiAppError({
      code: "SYTUI_THEME_INVALID",
      message: `tailwind.theme is not valid CSS: ${String(reason)} at line ${String(line)}, column ${String(column)}`,
      remedy: "fix the CSS passed as tailwind.theme",
    });
  }
}

/** The texts in `from` by node id, in document order. */
function textsIn(from: DirectInstance, texts = new Map<string, string>()): Map<string, string> {
  if (from.text !== null) texts.set(from.handle.node.toString(10), from.text);
  for (const child of from.children) textsIn(child, texts);
  return texts;
}

/** The source text a painted node came from, with the line and the box that hold it. */
function sourceTextOf(graph: ReturnType<typeof createHostLink>["graph"], node: string) {
  const instance = graph.resolve(BigInt(node));
  if (instance === undefined || instance.text === null) return undefined;
  let line: DirectInstance | null = null;
  let row: DirectInstance | null = null;
  let block: DirectInstance | null = null;
  let box: string | null = null;
  let cell: string | null = null;
  for (let up = instance.parent; up !== null; up = up.parent) {
    if (up.tag === "td" || up.tag === "th") cell ??= up.handle.node.toString(10);
    if (up.tag === "tr") row ??= up;
    if (up.props["data-text-line"] !== undefined) line ??= up;
    if (!isInlineTag(up.tag)) block ??= up;
    const name: unknown = up.props["data-selection-box"];
    if (typeof name === "string") box ??= name;
  }
  const flow = (cell === null ? line : row) ?? block ?? instance;
  return {
    text: instance.text,
    masked: instance.props.inputMask === true,
    line: line?.handle.node.toString(10) ?? null,
    flow: flow.handle.node.toString(10),
    texts: () => textsIn(flow),
    box,
    cell,
    path: () => pathTo(instance),
    cover: (over: string) => coverOf(graph.resolve(BigInt(over)), instance),
  };
}

function pathTo(instance: DirectInstance): readonly TextSelectionStep[] {
  const path: TextSelectionStep[] = [];
  for (let at: DirectInstance | null = instance; at !== null; at = at.parent)
    path.push({
      node: at.handle.node.toString(10),
      index: at.parent?.children.indexOf(at) ?? 0,
    });
  return path.toReversed();
}

/** The largest element that holds `over` and not `text`. */
function coverOf(over: DirectInstance | undefined, text: DirectInstance): string | null {
  const around = new Set<DirectInstance>();
  for (let at: DirectInstance | null = text; at !== null; at = at.parent) around.add(at);
  let box: DirectInstance | null = null;
  for (let at = over ?? null; at !== null && !around.has(at); at = at.parent) box = at;
  return box?.handle.node.toString(10) ?? null;
}

/** How HTML tags are lowered; the web preset implies `preflight` and logs each rewrite once. */
function htmlOptions(preflight: boolean | undefined, preset: AppTailwindOptions["preset"]) {
  if (preset !== "web") return preflight === undefined ? {} : { preflight };
  const logged = new Set<string>();
  const onRewrite = ({ tag, removed }: WebRewrite): void => {
    const key = `${tag} ${removed}`;
    if (logged.has(key)) return;
    logged.add(key);
    logEvent("info", "sytui.preset.rewrite", { tag, removed });
  };
  return { preflight: preflight ?? true, onRewrite };
}

/** What a console reads of a mounted element. */
function elementReads(
  graph: Pick<ReturnType<typeof createDirectInteractionGraph>, "resolve">,
  compiler: TailwindCompiler,
): {
  readonly elementOf: (node: bigint) => DirectInstance | undefined;
  readonly classRecords: (node: bigint) => readonly ProgramRecord[];
  readonly refusedClasses: (node: bigint) => readonly RefusedClass[];
} {
  // The plain form of attached classes is pinned in the compiler, so this compiles no new class.
  const compiled = (node: bigint) => {
    const classes = graph.resolve(node)?.classes ?? "";
    return classes === "" ? null : compiler.compileClasses(classLists(classes).plain);
  };
  return {
    elementOf: (node) => graph.resolve(node),
    classRecords: (node) => compiled(node)?.records ?? [],
    refusedClasses: (node) => {
      const result = compiled(node);
      if (result === null) return [];
      // A class can be refused in part, or only change nothing beside another: those still apply.
      const applied = new Set(result.records.map(({ candidate }) => candidate));
      return [
        ...result.unknown.map((name) => ({ name, reason: "unknown" as const })),
        ...result.unsupported
          .filter(({ candidate }) => !applied.has(candidate))
          .map(({ candidate }) => ({ name: candidate, reason: "unsupported" as const })),
      ];
    },
  };
}

const hasFewColors = (depth: string | undefined): boolean =>
  depth === "ansi16" || depth === "monochrome";

export function createDirectAppAssembly(options: DirectAppAssemblyOptions): DirectAppAssembly {
  const sessionGeneration = options.sessionGeneration ?? 1n;
  const transactionAllocator = new NativeMutationTransactionAllocator();
  const nodeAllocator = createNodeAllocator();
  const { preflight, preset, ...compilerOptions } = options.tailwind ?? {};
  // Alone, `preflight` and `preset` change no class: the shared default compiler serves.
  const tailwind = Object.keys(compilerOptions).length === 0 ? undefined : compilerOptions;
  const themed = themedOptions(tailwind);
  const compilers = createCompilerSlot(themed.options);

  const onHandlerError =
    options.strictHandlers === true ? undefined : handlerErrorReporter(options.onError);
  const hostLink = createHostLink(onHandlerError);
  const { ascii, defaultFocusTarget, focusedNode, graph, style } = hostLink;
  const env = createDirectEnvironment({
    ...environmentOptions(options),
    noColor: () => {
      const { styleEnvironment } = style();
      return styleEnvironment?.noColor === true || styleEnvironment?.colorDepth === "monochrome";
    },
    ascii,
    fewColors: () => hasFewColors(style().styleEnvironment?.colorDepth),
    ...(onHandlerError === undefined ? {} : { handlerError: onHandlerError }),
  });

  const profiler = options.profile === undefined ? undefined : new FrameProfiler(options.profile);
  const signals = new DirectFrameSignals(profiler);
  const root = createDirectRoot({
    onError: signals.fail,
    onHandledError: (error) =>
      logEvent("warn", "sytui.react.error-handled", { message: errorText(error) }),
    nodeAllocator,
    transactionAllocator,
    ascii,
    ...htmlOptions(preflight, preset),
    onTextCut: (message) => logEvent("warn", "sytui.react.text-over-limit", { message }),
    ...(options.fitHeight === undefined ? {} : { fitHeight: options.fitHeight }),
    classPolicy: createDirectClassPolicy(
      compilers.compiler,
      options.strictUtilities,
      signals.requestFrame,
      (names) => theme.scheme.declare(names),
    ),
    interactionGraph: graph,
    gate: { active: () => signals.listeners.size > 0, requestFrame: signals.requestFrame },
  });
  env.attach(root);
  const theme = themeScopesOn(root, options, themed, compilers.compiler);
  profiler?.watch(root);
  hostLink.onFocusRequest(signals.requestFrameSoon);
  const notice = createInputNotice();
  const events = assemblyEvents(
    env,
    root,
    signals.requestFrameSoon,
    profiler,
    hostLink,
    options,
    onHandlerError,
    notice.notify,
  );
  const publisher = new DirectFramePublisher({
    graph,
    sessionGeneration,
    transactionAllocator,
    onCommitted: options.onCommitted,
    profiler,
    overlays: () => source.direct.overlays(),
    requestFrame: signals.requestFrameSoon,
    counter: root,
  });
  const renderRoot: SytuiRenderRoot = (_element, context) => {
    assertStyleTheme(style());
    return publisher.publish(context);
  };
  const renderer = createDeferredRenderer({ env, root, graph, theme, profiler, compilers });
  const unmount = createUnmount({ renderer, signals, root, env, compilers });
  const source = createDirectFrameSource({
    focusTarget: (target) => graph.focusTarget(target),
    root,
    env,
    signals,
    publisher,
    events,
    terminalFocus: graph.terminalFocus,
    transactionAllocator,
    focusedNode,
    defaultFocusTarget,
    pendingFocus: graph.pendingFocusTarget.bind(graph),
    holdOffset: graph.holdOffset.bind(graph),
    ...elementReads(graph, compilers.compiler),
    sourceTextOf: (node) => sourceTextOf(graph, node),
    renderRoot,
    tellArrivals: (placements, batch) => graph.tellArrivals(placements, batch),
    tellImageFailures: (problems, batch) => graph.tellImageFailures(problems, batch),
    bind: hostLink.bind,
    profiler,
    prepare: () => renderer.ready,
    onContext: () => {
      const { colorScheme = "dark", colorDepth } = style().styleEnvironment ?? {};
      theme.scheme.follow(colorScheme, colorDepth === "ansi16");
      renderer.onContext();
    },
    dispose: unmount,
  });
  return {
    profiler,
    onHandlerError,
    root,
    events,
    actionRegistry: env.actionRegistry,
    source,
    renderRoot,
    leftOutOfTabOrder: (nodeId) => leftOutOfTabOrder(graph.resolve(BigInt(nodeId))),
    namedByAria: (nodeId) => namedByAria(graph.resolve(BigInt(nodeId))),
    ready: renderer.ready,
    render: (element, surround = (tree) => tree) =>
      renderer.render(notice.wrap(surround(element)), isStrictRoot(element)),
    unmount,
  };
}
