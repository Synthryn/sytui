import {
  ControllerInputError,
  failure,
  invalidInput,
  success,
  type ControllerInput,
  type ControllerItem,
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
      try {
        this.#submenuDelay = menuDelay(options.submenuDelay, DEFAULT_MENU_SUBMENU_DELAY_MS);
        this.#submenuCloseDelay = menuDelay(options.submenuCloseDelay, this.#submenuDelay);
      } catch (cause: unknown) {
        throw new ControllerInputError(
          cause instanceof Error ? cause.message : "invalid menu delay",
        );
      }
    }

    override get snapshot(): MenuSnapshot {
      return Object.freeze({
        ...super.snapshot,
        submenuOpenId: this.#submenuOpenId,
        pendingSubmenuId: this.#pendingSubmenuId,
      });
    }

    override dispatch(input: ControllerInput): ControllerResult<SelectionDispatch> {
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
      return dispatched.result;
    }

    override dispose(): ControllerResult<null> {
      this.cancelSubmenuTimer();
      return super.dispose();
    }

    private scheduleSubmenu(id: string | null, delay: number): ControllerResult<null> {
      this.cancelSubmenuTimer();
      if (delay === 0) {
        this.#submenuOpenId = id;
        this.commitMenuSnapshot();
        return success(null);
      }
      this.#pendingSubmenuId = id;
      const token = {};
      this.#submenuToken = token;
      try {
        const timer = scheduleMenuTimer(
          this.#scheduler,
          () => {
            if (this.#submenuToken !== token) return;
            this.#submenuToken = null;
            this.#submenuTimer = null;
            this.#pendingSubmenuId = null;
            this.#submenuOpenId = id;
            this.commitMenuSnapshot();
          },
          delay,
        );
        if (this.#submenuToken === token) this.#submenuTimer = timer;
        else timer.cancel();
        if (this.#submenuToken === token) this.commitMenuSnapshot();
        return success(null);
      } catch (cause: unknown) {
        this.#submenuToken = null;
        this.#submenuTimer = null;
        this.#pendingSubmenuId = null;
        return failure(
          invalidInput(
            "menu.submenu.schedule",
            cause instanceof Error ? cause.name : "error",
            "an available scheduler",
          ),
        );
      }
    }

    private cancelSubmenuTimer(): void {
      this.#submenuTimer?.cancel();
      this.#submenuTimer = null;
      this.#submenuToken = null;
      this.#pendingSubmenuId = null;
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
): ControllerResult<SelectionDispatch> {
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

function menuDispatch(
  snapshot: MenuSnapshot,
  commandId: string,
  activated: boolean,
  previousRevision: bigint,
): ControllerResult<SelectionDispatch> {
  return success(
    Object.freeze({
      commandId,
      changed: snapshot.revision !== previousRevision,
      activated,
      snapshot,
    }),
  );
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
