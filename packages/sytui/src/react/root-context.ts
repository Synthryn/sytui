import type { HandlerErrorReporter } from "../runtime/handler-error-reporter.ts";
import * as React from "react";
import type { ReactElement, ReactNode } from "react";
import type {
  SytuiCapabilityInspection,
  SytuiCapabilitySnapshot,
  SytuiClipboard,
  SytuiDetection,
  SytuiEnvironment,
  SytuiNotify,
  SytuiProgramStatusSupport,
  SytuiTerminalProgress,
  SytuiTerminalColorsRead,
  SytuiTerminalName,
  SytuiTerminalTitle,
  SytuiWriteSequence,
} from "./app-controls.ts";
import type { RenderContext, UIActionHandler, UIActionResult } from "../jsx/index.ts";

const DEFAULT_CONTEXT: RenderContext = Object.freeze({
  viewport: Object.freeze({ columns: 80, rows: 24 }),
});

type RenderMode = "idle" | "frame" | "eager";

/**
 * The context the host last rendered the root with. Components re-render when the viewport
 * changes. Other host fields, such as a measured scroll reader recreated every frame, are read
 * live so they never trigger a render. A field read outside a host frame comes from the previous
 * frame's context, so its readers render again in the next one: that makes the eager read of a
 * host whose lookups are frame-bound current.
 */
export class RenderContextStore {
  #latest: RenderContext = DEFAULT_CONTEXT;
  #snapshot: RenderContext = DEFAULT_CONTEXT;
  #fields = "";
  #mode: RenderMode = "idle";
  #staleRead = false;
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly get = (): RenderContext => this.#snapshot;

  /**
   * Run React's `render` as part of a host frame (the context last recorded by
   * `update`) or as an eager render outside any frame. Host fields read by an
   * eager render are the previous frame's.
   */
  runRender(mode: "frame" | "eager", render: () => void): void {
    const previous = this.#mode;
    if (mode === "eager" && previous !== "idle") {
      render();
      return;
    }
    this.#mode = mode;
    try {
      render();
    } finally {
      this.#mode = previous;
    }
  }

  /** Record `next`; returns whether components must re-render. */
  update(next: RenderContext): boolean {
    const previous = this.#snapshot.viewport;
    this.#latest = next;
    // A host field appearing or disappearing needs a new snapshot, since the
    // snapshot exposes only the fields of the context it was built from.
    const fields = Object.keys(next).toSorted().join();
    const stale = this.#staleRead;
    this.#staleRead = false;
    if (
      previous.columns === next.viewport.columns &&
      previous.rows === next.viewport.rows &&
      fields === this.#fields &&
      !stale
    ) {
      return false;
    }
    this.#fields = fields;
    this.#snapshot = this.#liveSnapshot(next);
    for (const listener of this.#listeners) listener();
    return true;
  }

  #liveSnapshot(next: RenderContext): RenderContext {
    const snapshot: RenderContext = { viewport: next.viewport };
    for (const key of Object.keys(next)) {
      if (key === "viewport") continue;
      Object.defineProperty(snapshot, key, {
        enumerable: true,
        get: (): unknown => {
          // The markup provider is loaded once per app and never changes, so no reader needs a second render.
          if (this.#mode === "eager" && key !== "markup") this.#staleRead = true;
          return Reflect.get(this.#latest, key);
        },
      });
    }
    return Object.freeze(snapshot);
  }
}

const StoreContext = React.createContext<RenderContextStore | null>(null);

/** The root's action ownership, as seen by the components it renders. */
export interface ReactActionScope {
  register(commandId: string, handler: UIActionHandler): UIActionResult<null>;
  unregister(commandId: string): void;
}

const ActionScopeContext = React.createContext<ReactActionScope | null>(null);

/** The painted node of one scrollback item, as the native session names it. */
export interface ScrollbackTarget {
  readonly session: string;
  readonly node: string;
  readonly generation: string;
}

/**
 * What a `<Scrollback>` item is to a terminal that knows shell integration marks (OSC 133):
 * a prompt, the start of output, or the end of a command with its exit code.
 */
export type ScrollbackMark = "prompt" | "output" | { readonly end: number };

/** An item of a `<Scrollback>` that the host is to paint. */
export interface ScrollbackEntry {
  readonly index: number;
  readonly target: ScrollbackTarget | null;
  readonly mark?: ScrollbackMark | undefined;
}

/** One `<Scrollback>`: the items it still has to hand to the terminal, in order. */
export interface ScrollbackSource {
  /** How many items the last committed render has, written or not. */
  rendered(): number;
  /** Targets of the live detached views not yet claimed, lowest index first. */
  pending(): readonly ScrollbackEntry[];
  /** The first `count` items are in the terminal's scrollback. */
  emitted(count: number): void;
  /** The host claimed items up to `count` (exclusive); they are not offered again. */
  claim(count: number): void;
  /** The painted items still held for a rebuild, oldest first, at most the retention limit. */
  retained(): readonly ScrollbackEntry[];
  /** `clearScrollback` ran: the items claimed so far are no longer replayed. */
  reset(): void;
}

/** What `<Scrollback>` needs of the split-footer host that runs the application. */
export interface InlineScrollback {
  /** Whether the app runs split-footer, the only mode where scrollback exists. */
  readonly active: boolean;
  /** Items `<Scrollback>` keeps for a rebuild; 0 when the written scrollback is preserved. */
  readonly retain: number;
  register(source: ScrollbackSource): () => void;
}

/** What a component may ask of the application that runs it. */
export interface AppControls {
  /** Close the application; the run settles once the terminal is restored. Idempotent. */
  exit(): void;
  /**
   * Clear the screen and the terminal's scrollback, then repaint the footer. Rejects unless the app
   * runs `screenMode: "split-footer"`.
   */
  clearScrollback(): Promise<void>;
  /**
   * Tell the terminal the app's working directory (OSC 7), so that new tabs and splits start there.
   * Does nothing outside `screenMode: "split-footer"` or with `advanced.shellIntegration: false`.
   * Throws for a path with control characters.
   */
  setWorkingDirectory(path: string): void;
  /**
   * Restore the terminal and stop the process as Ctrl+Z does in a shell; `fg` re-enters and
   * repaints. Throws unless the app runs with `advanced.interrupts.jobControl: true`, and on Windows.
   */
  suspend(): void;
  /**
   * Set the terminal's modes again and draw the whole screen, images included: for a screen another
   * program wrote over, or a terminal that was attached again. Ctrl+L does this when no handler
   * takes the key. Calls close together share one repaint.
   */
  repaint(): void;
  /**
   * Give the terminal to another program, such as an editor or a pager, until `work` settles, then
   * draw everything again. See `SytuiApp.withTerminal`.
   */
  withTerminal<Result>(work: () => Promise<Result> | Result): Promise<Result>;
  /**
   * `false` hands the mouse back to the terminal, so its own selection works; `true` takes it
   * again. Calling it twice is harmless. See `SytuiApp.setMouseReporting`.
   */
  setMouseReporting(reporting: boolean): void;
  /** True while the first strokes of a key sequence wait for the next one. */
  readonly chordPending?: () => boolean;
  /** Writes the app's own OSC strings to the terminal, in order with frames. See `SytuiApp.writeSequence`. */
  readonly writeSequence: SytuiWriteSequence;
}

/** A reply the terminal sent to a query: the reply family, its command word and its payload. */
export interface TerminalReplyRecord {
  readonly kind: string;
  readonly command: string;
  readonly payload: string;
}

/** The running application as `run` hands it to the root; `useApp`, `useClipboard` and `useCapabilities` read it. */
export interface AppServices extends AppControls {
  /** Terminal clipboard; writes report unavailable until the application is running. */
  readonly clipboard: SytuiClipboard;
  /** Live, route-scoped capability evidence of the running application. */
  readonly capabilities: SytuiCapabilityInspection;
  /** Desktop notification; reports unavailable until the application is running. */
  readonly notify: SytuiNotify;
  /** Terminal window title; reports unavailable until the application is running. */
  readonly terminalTitle: SytuiTerminalTitle;
  /** Whether the terminal keeps program status; false until the application is running. */
  readonly programStatusSupport: SytuiProgramStatusSupport;
  readonly terminalProgress: SytuiTerminalProgress;
  /** The terminal's own colours; null until the application is running. */
  readonly terminalColors: SytuiTerminalColorsRead;
  /** The detected terminal environment; the same object while nothing detected has changed. */
  readonly environment: () => SytuiEnvironment;
  /** The capability evidence, the same object while nothing recorded has changed. */
  readonly capabilitySnapshot: () => SytuiCapabilitySnapshot;
  readonly inline: InlineScrollback;
  /** The app asked for the terminal's own font over pixel surfaces (`text: "terminal"`). */
  readonly terminalText?: boolean;
  /** The app asked for layout in device pixels (`layout: "pixels"`). */
  readonly pixelLayout?: boolean;
  /** Offers the host a terminal reply; true when it answered one of the application's own queries. */
  readonly onTerminalReply?: (reply: TerminalReplyRecord) => boolean;
}

/** The inline screen of the running application, or null where no `run()` application hosts the root. */
export function useInlineBridge(): InlineScrollback | null {
  return React.useContext(AppContext)?.inline ?? null;
}

const AppContext = React.createContext<AppServices | null>(null);

const NoColorContext = React.createContext<() => boolean>(() => false);
const AsciiContext = React.createContext<() => boolean>(() => false);
const FewColorsContext = React.createContext<() => boolean>(() => false);

const noSubscribe = (): (() => void) => () => undefined;

/** Whether the application draws on the Kitty (pixel) route; false on the cell route and where no `run()` application hosts the root. */
export function useKittyRoute(): boolean {
  const app = React.useContext(AppContext);
  return React.useSyncExternalStore(
    app?.capabilities.subscribe ?? noSubscribe,
    () => app?.environment().graphics.renderer.value === "kitty",
  );
}

// Terminals that answer the version query and draw sextants from shapes of their own, whatever
// the font holds. Others may show a missing-glyph box.
const OWN_SEXTANTS: readonly SytuiTerminalName[] = [
  "foot",
  "ghostty",
  "kitty",
  "konsole",
  "vte",
  "wezterm",
];

/** True only on the terminal's own answer: variables can name a terminal that is not attached. */
export function drawsSextants(terminal: SytuiDetection<SytuiTerminalName>): boolean {
  return terminal.confidence === "observed" && OWN_SEXTANTS.includes(terminal.value);
}

/**
 * Whether the terminal of the running application has said it is one that draws the sextant
 * characters itself, so they need no font; false until it answers and outside `run()`.
 */
export function useSextantGlyphs(): boolean {
  const app = React.useContext(AppContext);
  return React.useSyncExternalStore(
    app?.capabilities.subscribe ?? noSubscribe,
    () => app !== null && drawsSextants(app.environment().terminal),
  );
}

/** `pixels`: text and surfaces are pixels; `mixed`: pixel surfaces around the terminal's own text; `cells`: characters only. */
export type Drawing = "pixels" | "mixed" | "cells";

export function useDrawing(): Drawing {
  const kitty = useKittyRoute();
  const terminalText = React.useContext(AppContext)?.terminalText === true;
  return !kitty ? "cells" : terminalText ? "mixed" : "pixels";
}

/**
 * True where boxes stand at their CSS pixels: the application asked for `layout: "pixels"` and
 * pixels draw its text. A border is then one pixel wide and takes no row of its own, so a shift that
 * stands in for a part of a row on the cell grid must not apply.
 */
export function usePixelLayout(): boolean {
  const drawing = useDrawing();
  return React.useContext(AppContext)?.pixelLayout === true && drawing === "pixels";
}

/** Whether the running host draws without colour; components with no visible shape then mark it with text. */
export function useNoColor(): boolean {
  return React.useContext(NoColorContext)();
}

/** Whether the host draws in 16 colours or none: two close fills then paint as one, so an edge needs its own colour. */
export function useFewColors(): boolean {
  return React.useContext(FewColorsContext)();
}

/**
 * Whether characters draw the root in 16 colours. One question, so that where there are more colours
 * the terminal's answer to the graphics probe draws nothing again.
 */
export function useSixteenColorCells(): boolean {
  const app = React.useContext(AppContext);
  const fewColors = useFewColors();
  const noColor = useNoColor();
  const sixteen = fewColors && !noColor;
  return React.useSyncExternalStore(
    app?.capabilities.subscribe ?? noSubscribe,
    () => sixteen && app?.environment().graphics.renderer.value !== "kitty",
  );
}

/** Whether the root draws ASCII only (`styleEnvironment.ascii`): components then pick glyphs every font has, as `<icon>` does. */
export function useAscii(): boolean {
  return React.useContext(AsciiContext)();
}

const OpenLinksContext = React.createContext(true);

/** `run`'s `openLinks`: whether a link without a handler of its own opens its address. */
export function useOpenLinks(): boolean {
  return React.useContext(OpenLinksContext);
}

/** Takes what a handler threw outside an event delivery; null where the app asked for strict handlers. */
const HandlerErrorContext = React.createContext<HandlerErrorReporter | null>(null);

/**
 * The app's handler error reporter, for a component that calls a handler from its own timer or
 * stream, where no delivery guards it.
 */
export function useHandlerErrorReporter(): HandlerErrorReporter | null {
  return React.useContext(HandlerErrorContext);
}

export function RenderContextProvider({
  store,
  actions,
  app,
  noColor,
  ascii,
  fewColors,
  handlerError,
  openLinks,
  children,
}: {
  readonly store: RenderContextStore;
  readonly actions: ReactActionScope;
  readonly app: AppServices | null;
  readonly noColor: () => boolean;
  readonly ascii: () => boolean;
  readonly fewColors: () => boolean;
  readonly handlerError: HandlerErrorReporter | null;
  readonly openLinks: boolean;
  readonly children?: ReactNode;
}): ReactElement {
  return React.createElement(
    StoreContext.Provider,
    { value: store },
    React.createElement(
      ActionScopeContext.Provider,
      { value: actions },
      React.createElement(
        AppContext.Provider,
        { value: app },
        React.createElement(
          NoColorContext.Provider,
          { value: noColor },
          React.createElement(
            AsciiContext.Provider,
            { value: ascii },
            React.createElement(
              FewColorsContext.Provider,
              { value: fewColors },
              React.createElement(
                HandlerErrorContext.Provider,
                { value: handlerError },
                React.createElement(OpenLinksContext.Provider, { value: openLinks }, children),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

function useAppServices(hook: string): AppServices {
  const app = React.useContext(AppContext);
  if (app === null) throw new TypeError(`${hook} requires an application started with run()`);
  return app;
}

/** The running application's controls. Requires a root created for `run()`. */
export function useApp(): AppControls {
  return useAppServices("useApp");
}

/** Clipboard writes through the terminal of the running application. */
export function useClipboard(): SytuiClipboard {
  return useAppServices("useClipboard").clipboard;
}

/** The clipboard of the running application, or `undefined` where no `run()` application hosts the root. */
export function useOptionalClipboard(): SytuiClipboard | undefined {
  return React.useContext(AppContext)?.clipboard;
}

/** Desktop notifications through the terminal of the running application. */
export function useNotify(): SytuiNotify {
  return useAppServices("useNotify").notify;
}

/** The terminal window title of the running application; `null` restores the person's own. */
export function useTerminalTitle(): SytuiTerminalTitle {
  return useAppServices("useTerminalTitle").terminalTitle;
}

/** Progress on the tab or taskbar of the running application's terminal; `null` removes it. */
export function useTerminalProgress(): SytuiTerminalProgress {
  return useAppServices("useTerminalProgress").terminalProgress;
}

/** Asks whether the terminal of the running application keeps program status (`OSC 7501`). */
export function useProgramStatusSupport(): SytuiProgramStatusSupport {
  return useAppServices("useProgramStatusSupport").programStatusSupport;
}

/**
 * The app's `terminalColors`: asks the terminal for its own foreground, background and first
 * sixteen palette colours.
 */
export function useTerminalColors(): SytuiTerminalColorsRead {
  return useAppServices("useTerminalColors").terminalColors;
}

/**
 * What the terminal environment is (SSH, multiplexer, terminal, graphics, keyboard, clipboard,
 * notifications), each field with its confidence. Re-renders the component when evidence that
 * arrives later, such as a probe reply, changes a field.
 */
export function useEnvironment(): SytuiEnvironment {
  const app = useAppServices("useEnvironment");
  return React.useSyncExternalStore(app.capabilities.subscribe, app.environment);
}

/**
 * Terminal capability evidence of the running application. Re-renders the component when the
 * evidence changes; the returned object is new for each change, so memoized children see it.
 */
export function useCapabilities(): SytuiCapabilityInspection {
  const app = useAppServices("useCapabilities");
  const snapshot = React.useSyncExternalStore(app.capabilities.subscribe, app.capabilitySnapshot);
  return React.useMemo(
    () =>
      Object.freeze({
        snapshot,
        get pointer() {
          return app.capabilities.pointer;
        },
        get: (feature: string) => app.capabilities.get(feature),
        supports: (feature: string) => app.capabilities.supports(feature),
        subscribe: app.capabilities.subscribe,
      }),
    [app, snapshot],
  );
}

/**
 * Own an action handler for as long as the calling component is mounted.
 *
 * The handler answers `commandId` from the commit that mounts the component
 * until the commit that removes it. A dispatch that arrives afterwards, such as
 * a late keypress or click routed from a frame that still showed the component,
 * is refused instead of running on state the component no longer owns. The
 * subtree is the owner, so the application never collects the node ids a frame
 * carries to decide whether an action is still live. Give each component
 * instance its own command id, such as one per list row: registering an id that
 * another component owns replaces its handler, and either unmount retires it.
 *
 * The latest `handler` always runs; changing it does not re-register.
 */
export function useAction(commandId: string, handler: UIActionHandler): void {
  const scope = React.useContext(ActionScopeContext);
  if (scope === null) throw new TypeError("useAction requires a SyTUI React root");
  const latest = React.useRef(handler);
  React.useInsertionEffect(() => {
    latest.current = handler;
  });
  // A layout effect, so removal retires the handler inside the commit that
  // removes the component, before the next frame can route an input to it.
  React.useLayoutEffect(() => {
    const registered = scope.register(commandId, (context, interaction) =>
      latest.current(context, interaction),
    );
    if (!registered.ok) {
      throw new TypeError(`useAction could not register ${commandId}: ${registered.error.code}`);
    }
    return () => scope.unregister(commandId);
  }, [scope, commandId]);
}

/**
 * The context the host renders with: the live viewport and any host-supplied
 * fields such as measured scroll. Components re-render when it changes.
 *
 * The root is host-neutral, so the default type is the JSX-layer context.
 * An app running under the `@synthryn/sytui` facade names the precise host type once,
 * `useRenderContext<RenderContext>()` with `RenderContext` from `@synthryn/sytui`,
 * instead of casting the result; the facade renders the root with that type.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the caller names the host context the root renders with
export function useRenderContext<Context extends RenderContext = RenderContext>(): Context {
  const store = React.useContext(StoreContext);
  if (store === null) throw new TypeError("useRenderContext requires a SyTUI React root");
  return React.useSyncExternalStore(store.subscribe, store.get, store.get) as Context;
}

/** An object that is the same for all components of one app, and of no other app. */
export function useAppIdentity(): object {
  const store = React.useContext(StoreContext);
  if (store === null) throw new TypeError("a component requires a SyTUI React root");
  return store;
}

/**
 * Request keyboard focus for a node, such as the field a search result names.
 * The host applies the request when the next frame commits, if the node is
 * eligible then (an open modal excludes nodes outside it) and the user has not
 * moved focus since the call. It is safe during render and in effects, and the
 * host renders a frame for it. `nodeId` is the explicit `id` of the element or
 * the canonical decimal id from an action context.
 */
export function useFocusRequest(): (nodeId: bigint | string) => void {
  const context = useRenderContext();
  return React.useCallback(
    (nodeId) => {
      const request = context.requestFocus;
      if (request === undefined) {
        throw new TypeError("this host does not accept focus requests");
      }
      request(nodeId);
    },
    [context],
  );
}

/** What the host will lower for one frame. */
interface ReactCommittedFrame {
  readonly viewport: RenderContext["viewport"];
  /** Canonical decimal node ids of the committed tree. */
  readonly nodeIds: ReadonlySet<string>;
}

/**
 * Observe each frame the host lowers: the viewport it resolved with and the node ids the
 * committed tree carries. Runs synchronously after React has committed and before the host
 * lowers the frame. Must not render, mutate React state or throw; a throw fails the frame.
 */
export type ReactRootCommittedObserver = (frame: ReactCommittedFrame) => void;
