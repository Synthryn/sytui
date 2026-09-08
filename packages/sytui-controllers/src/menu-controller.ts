import {
  ControllerInputError,
  failure,
  invalidInput,
  success,
  type ControllerInput,
  type ControllerItem,
  type ControllerDispatch,
  type ControllerListener,
  type ControllerResult,
  MAX_TEXT_LENGTH,
} from "./shared.ts";
import type {
  SelectionController,
  SelectionControllerOptions,
  SelectionDispatch,
  SelectionSnapshot,
} from "./selection.ts";
import {
  defaultInteractionScheduler,
  interactionDelay,
  resolveInteractionTimingPolicy,
  type InteractionEnvironment,
  type InteractionScheduler,
  type InteractionTimingPolicy,
  type InteractionTimer,
} from "./timing.ts";

export const MAX_MENU_SUBMENU_DELAY_MS = 60_000;
export const DEFAULT_MENU_SUBMENU_DELAY_MS = 150;

export type MenuSchedulerTimer = InteractionTimer;
export type MenuScheduler = InteractionScheduler;

export const defaultMenuScheduler: MenuScheduler = defaultInteractionScheduler;

export function menuDelay(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_MENU_SUBMENU_DELAY_MS
  ) {
    throw new Error("menu submenu delay must be bounded");
  }
  return Math.floor(value);
}

export function menuSubmenuCommand(input: ControllerInput): "open" | "close" | undefined {
  const commandId =
    input.kind === "command" || input.kind === "pointer" ? input.commandId : undefined;
  if (commandId === "menu.submenu.open") return "open";
  if (commandId === "menu.submenu.close") return "close";
  return undefined;
}

export function menuTargetId(
  snapshot: SelectionSnapshot,
  input: ControllerInput,
): string | undefined {
  const target = input.kind === "pointer" || input.kind === "command" ? input.itemId : undefined;
  if (target !== undefined) return target;
  const index = input.kind === "pointer" || input.kind === "command" ? input.index : undefined;
  if (index !== undefined && Number.isInteger(index)) return snapshot.items[index]?.id;
  return snapshot.activeId ?? undefined;
}

export interface MenuSnapshot extends SelectionSnapshot {
  readonly submenuOpenId: string | null;
  readonly pendingSubmenuId: string | null;
}

export interface MenuControllerOptions extends SelectionControllerOptions {
  readonly scheduler?: MenuScheduler;
  readonly submenuDelay?: number;
  readonly submenuCloseDelay?: number;
  /** Collapse decorative submenu delay for reduced-motion users. */
  readonly reducedMotion?: boolean;
  /** Route and motion evidence used to derive submenu timing. */
  readonly environment?: InteractionEnvironment;
}

export interface MenuControllerInstance extends SelectionController {
  readonly snapshot: MenuSnapshot;
  subscribe(listener: ControllerListener<MenuSnapshot>): () => void;
  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<MenuSnapshot>>;
}

export function createMenuControllerClass(
  Base: typeof SelectionController,
): new (options: MenuControllerOptions) => MenuControllerInstance {
  return class MenuController extends Base {
    #typeahead = "";
    readonly #scheduler: MenuScheduler;
    readonly #submenuDelay: number;
    readonly #submenuCloseDelay: number;
    readonly #timingPolicy: InteractionTimingPolicy;
    #submenuOpenId: string | null = null;
    #pendingSubmenuId: string | null = null;
    #submenuTimer: MenuSchedulerTimer | null = null;
    #submenuToken: object | null = null;

    constructor(options: MenuControllerOptions) {
      super(options);
      this.#scheduler = options.scheduler ?? defaultMenuScheduler;
      this.#timingPolicy = resolveInteractionTimingPolicy({
        ...options.environment,
        ...(options.reducedMotion === undefined ? {} : { reducedMotion: options.reducedMotion }),
      });
      const delays = resolveMenuDelays(options);
      this.#submenuDelay = delays.open;
      this.#submenuCloseDelay = delays.close;
    }

    override get snapshot(): MenuSnapshot {
      return menuSnapshot(super.snapshot, this.#submenuOpenId, this.#pendingSubmenuId);
    }

    override subscribe(listener: ControllerListener<MenuSnapshot>): () => void {
      return super.subscribe((snapshot) =>
        listener(menuSnapshot(snapshot, this.#submenuOpenId, this.#pendingSubmenuId)),
      );
    }

    override dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<MenuSnapshot>> {
      const submenuCommand = menuSubmenuCommand(input);
      if (submenuCommand !== undefined) {
        const active = this.active("menu.submenu.dispatch");
        if (!active.ok) return failure(active.error);
        return dispatchSubmenu(
          input,
          submenuCommand,
          super.snapshot,
          () => this.snapshot,
          this.#submenuOpenId,
          this.#pendingSubmenuId,
          this.#submenuDelay,
          this.#submenuCloseDelay,
          this.#timingPolicy,
          (id, delay) => this.scheduleSubmenu(id, delay),
        );
      }
      const dispatched = dispatchMenuInput(this, input, this.#typeahead, () => {
        this.#typeahead = "";
        return super.dispatch(input);
      });
      this.#typeahead = dispatched.query;
      return mapMenuDispatch(dispatched.result, this.snapshot);
    }

    override dispose(): ControllerResult<null> {
      this.cancelSubmenuTimer();
      return super.dispose();
    }

    private scheduleSubmenu(id: string | null, delay: number): ControllerResult<null> {
      if (delay === 0) {
        if (
          this.#submenuOpenId === id &&
          noMenuTransitionPending(this.#submenuTimer, this.#submenuToken, this.#pendingSubmenuId)
        ) {
          return success(null);
        }
        this.cancelSubmenuTimer();
        this.#submenuOpenId = id;
        this.commitMenuSnapshot();
        return success(null);
      }
      const previousTimer = this.#submenuTimer;
      const previousToken = this.#submenuToken;
      const previousPendingId = this.#pendingSubmenuId;
      this.#pendingSubmenuId = id;
      const token = {};
      this.#submenuToken = token;
      const scheduled = scheduleMenuTransition(
        this.#scheduler,
        token,
        delay,
        previousTimer,
        (candidate) => this.#submenuToken === candidate,
        () => {
          this.#submenuToken = null;
          this.#submenuTimer = null;
          this.#pendingSubmenuId = null;
          this.#submenuOpenId = id;
          this.commitMenuSnapshot();
        },
      );
      if (!scheduled.ok) {
        this.#submenuToken = previousToken;
        this.#submenuTimer = previousTimer;
        this.#pendingSubmenuId = previousPendingId;
        return failure(scheduled.error);
      }
      if (this.#submenuToken === token) {
        this.#submenuTimer = scheduled.value;
        this.commitMenuSnapshot();
      }
      return success(null);
    }

    private cancelSubmenuTimer(): void {
      this.#submenuTimer?.cancel();
      this.#submenuTimer = this.#submenuToken = null;
      this.#pendingSubmenuId = null;
    }

    protected override commit(next: SelectionSnapshot): ControllerResult<SelectionSnapshot> {
      return super.commit(menuSnapshot(next, this.#submenuOpenId, this.#pendingSubmenuId));
    }

    private commitMenuSnapshot(): void {
      this.commit(Object.freeze({ ...super.snapshot, revision: this.nextRevision() }));
    }
  };
}

function dispatchSubmenu(
  input: ControllerInput,
  command: "open" | "close",
  selection: SelectionSnapshot,
  snapshot: () => MenuSnapshot,
  openId: string | null,
  pendingId: string | null,
  openDelay: number,
  closeDelay: number,
  timingPolicy: InteractionTimingPolicy,
  schedule: (id: string | null, delay: number) => ControllerResult<null>,
): ControllerResult<ControllerDispatch<MenuSnapshot>> {
  if (command === "close") {
    const item = selection.items.find((candidate) => candidate.id === (openId ?? pendingId));
    const scheduled = schedule(
      null,
      interactionDelay(item?.submenuCloseDelay ?? closeDelay, timingPolicy),
    );
    if (!scheduled.ok) return failure(scheduled.error);
    return menuDispatch(snapshot(), "menu.submenu.close", false, selection.revision);
  }
  const target = menuTargetId(selection, input);
  if (target === undefined) {
    return failure(invalidInput("menu.submenu.open", "missing", "an existing submenu item"));
  }
  const item = selection.items.find((candidate) => candidate.id === target);
  if (item === undefined || item.disabled === true) {
    return failure(invalidInput("menu.submenu.open", target, "an enabled submenu item"));
  }
  const delay = item.submenuDelay ?? openDelay;
  if (
    !Number.isFinite(delay) ||
    delay < 0 ||
    delay > MAX_MENU_SUBMENU_DELAY_MS ||
    !Number.isInteger(delay)
  ) {
    return failure(invalidInput("menu.submenu.open", String(delay), "a bounded submenu delay"));
  }
  const scheduled = schedule(target, interactionDelay(delay, timingPolicy));
  if (!scheduled.ok) return failure(scheduled.error);
  return menuDispatch(snapshot(), "menu.submenu.open", false, selection.revision);
}

function scheduleMenuTimer(
  scheduler: MenuScheduler,
  callback: () => void,
  delay: number,
): MenuSchedulerTimer {
  let timer: MenuSchedulerTimer | undefined;
  const pending = { cancel: (): void => timer?.cancel() };
  timer = scheduler.schedule(callback, delay);
  return pending;
}

function scheduleMenuTransition(
  scheduler: MenuScheduler,
  token: object,
  delay: number,
  previousTimer: MenuSchedulerTimer | null,
  isCurrent: (token: object) => boolean,
  finish: () => void,
): ControllerResult<MenuSchedulerTimer> {
  try {
    const timer = scheduleMenuTimer(
      scheduler,
      () => {
        if (isCurrent(token)) finish();
      },
      delay,
    );
    if (!isCurrent(token)) {
      timer.cancel();
      previousTimer?.cancel();
    } else {
      previousTimer?.cancel();
    }
    return success(timer);
  } catch (cause: unknown) {
    return failure(
      invalidInput(
        "menu.submenu.schedule",
        cause instanceof Error ? cause.name : "error",
        "an available scheduler",
      ),
    );
  }
}

function noMenuTransitionPending(
  timer: MenuSchedulerTimer | null,
  token: object | null,
  pendingId: string | null,
): boolean {
  return timer === null && token === null && pendingId === null;
}

function resolveMenuDelays(options: MenuControllerOptions): {
  readonly open: number;
  readonly close: number;
} {
  try {
    const open = menuDelay(options.submenuDelay, DEFAULT_MENU_SUBMENU_DELAY_MS);
    return { open, close: menuDelay(options.submenuCloseDelay, open) };
  } catch (cause: unknown) {
    throw new ControllerInputError(cause instanceof Error ? cause.message : "invalid menu delay");
  }
}

function menuDispatch(
  snapshot: MenuSnapshot,
  commandId: string,
  activated: boolean,
  previousRevision: bigint,
): ControllerResult<ControllerDispatch<MenuSnapshot>> {
  return success(
    Object.freeze({
      commandId,
      changed: snapshot.revision !== previousRevision,
      activated,
      snapshot,
    }),
  );
}

function mapMenuDispatch(
  result: ControllerResult<SelectionDispatch>,
  snapshot: MenuSnapshot,
): ControllerResult<ControllerDispatch<MenuSnapshot>> {
  if (!result.ok) return failure(result.error);
  return success(
    Object.freeze({
      ...result.value,
      snapshot,
    }),
  );
}

function menuSnapshot(
  snapshot: SelectionSnapshot,
  submenuOpenId: string | null,
  pendingSubmenuId: string | null,
): MenuSnapshot {
  return Object.freeze({ ...snapshot, submenuOpenId, pendingSubmenuId });
}

interface MenuDispatchOwner {
  readonly snapshot: SelectionSnapshot;
  focus(itemId: string): ControllerResult<SelectionSnapshot>;
}

export interface MenuDispatchResult {
  readonly query: string;
  readonly result: ControllerResult<SelectionDispatch>;
}

export function dispatchMenuInput(
  owner: MenuDispatchOwner,
  input: ControllerInput,
  query: string,
  fallback: () => ControllerResult<SelectionDispatch>,
): MenuDispatchResult {
  const text = menuTypeaheadText(input);
  if (text === null) return { query: "", result: fallback() };
  if (!isPrintableMenuQuery(text)) {
    return {
      query: "",
      result: failure(invalidInput("menu.typeahead", "invalid", "bounded printable text")),
    };
  }
  const nextQuery = `${query}${text}`.toLowerCase();
  const index = menuTypeaheadIndex(owner.snapshot.items, owner.snapshot.activeIndex, nextQuery);
  const fallbackIndex =
    index < 0 ? menuTypeaheadIndex(owner.snapshot.items, owner.snapshot.activeIndex, text) : index;
  const effectiveQuery = index < 0 ? text : nextQuery;
  const item = owner.snapshot.items[fallbackIndex];
  if (item === undefined) return { query: effectiveQuery, result: unchanged(owner.snapshot) };
  const previousRevision = owner.snapshot.revision;
  const focused = owner.focus(item.id);
  if (!focused.ok) return { query: effectiveQuery, result: failure(focused.error) };
  return {
    query: effectiveQuery,
    result: success(
      Object.freeze({
        commandId: "menu.typeahead",
        changed: focused.value.revision !== previousRevision,
        activated: false,
        snapshot: focused.value,
      }),
    ),
  };
}

function menuTypeaheadText(input: ControllerInput): string | undefined | null {
  if (input.kind === "command") return input.commandId === "menu.typeahead" ? input.text : null;
  if (input.kind !== "keyboard") return null;
  if (
    input.modifiers?.some(
      (modifier) => modifier === "alt" || modifier === "control" || modifier === "meta",
    ) === true ||
    input.key.toLowerCase() === "j" ||
    input.key.toLowerCase() === "k" ||
    input.key === " " ||
    !isPrintableMenuKey(input.key)
  ) {
    return null;
  }
  return input.key;
}

function unchanged(snapshot: SelectionSnapshot): ControllerResult<SelectionDispatch> {
  return success(
    Object.freeze({
      commandId: "menu.typeahead",
      changed: false,
      activated: false,
      snapshot,
    }),
  );
}

function menuTypeaheadIndex(
  items: readonly ControllerItem[],
  currentIndex: number,
  query: string,
): number {
  if (items.length === 0 || query.length === 0) return -1;
  const start = currentIndex < 0 || currentIndex >= items.length ? -1 : currentIndex;
  for (let offset = 1; offset <= items.length; offset += 1) {
    const index = (start + offset) % items.length;
    const item = items[index];
    if (
      item !== undefined &&
      item.disabled !== true &&
      item.label.toLowerCase().startsWith(query)
    ) {
      return index;
    }
  }
  return -1;
}

function isPrintableMenuQuery(value: string | undefined): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_TEXT_LENGTH) {
    return false;
  }
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f)) return false;
  }
  return true;
}

function isPrintableMenuKey(value: string | undefined): value is string {
  if (!isPrintableMenuQuery(value)) return false;
  const codePoint = value.codePointAt(0);
  return codePoint !== undefined && value.length === (codePoint > 0xffff ? 2 : 1);
}
