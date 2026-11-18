import { startTimer } from "../runtime/timers.ts";
import {
  ControllerBase,
  describeCause,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  MAX_CONTROLLER_ITEMS,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
} from "./shared.ts";
import { omitUndefined } from "../runtime/optional.ts";

/** Semantic tones understood by the framework's transient feedback surfaces. */
type ToastQueueTone = "danger" | "info" | "success" | "warning";

export const MAX_TOAST_QUEUE_ITEMS = 64;
const DEFAULT_TOAST_QUEUE_ITEMS = 5;
const MAX_TOAST_QUEUE_ID_LENGTH = 256;
const MAX_TOAST_QUEUE_TITLE_LENGTH = 4_096;
const MAX_TOAST_QUEUE_MESSAGE_LENGTH = 65_536;
const MAX_TOAST_QUEUE_DESCRIPTION_LENGTH = 65_536;
const MAX_TOAST_QUEUE_TIMEOUT_MS = 86_400_000;

/** A cancellable timer supplied by a host or deterministic test scheduler. */
export interface ToastQueueTimer {
  cancel(): void;
}

/** Timer boundary used by auto-expiring queue entries. */
export interface ToastQueueScheduler {
  schedule(callback: () => void, delayMs: number): ToastQueueTimer;
}

const defaultScheduler: ToastQueueScheduler = Object.freeze({
  schedule(callback: () => void, delayMs: number): ToastQueueTimer {
    return startTimer(callback, delayMs);
  },
});

/** A serializable notification that can be rendered by any toast surface. */
export interface ToastQueueItem {
  readonly id: string;
  readonly message: string;
  readonly title?: string;
  readonly description?: string;
  readonly tone?: ToastQueueTone;
  readonly dismissible?: boolean;
  readonly loading?: boolean;
  /** Optional deterministic auto-dismiss delay in milliseconds. */
  readonly timeoutMs?: number;
  /** Duration spelling accepted by UI callers; timeoutMs takes precedence. */
  readonly durationMs?: number;
}

export interface ToastQueueControllerOptions {
  readonly items?: readonly ToastQueueItem[];
  readonly maxItems?: number;
  /** Scheduler used for auto-dismiss; inject a fake scheduler in tests. */
  readonly scheduler?: ToastQueueScheduler;
  /** Default auto-dismiss delay for entries without their own timeout. */
  readonly timeoutMs?: number;
  /** Alias for timeoutMs. */
  readonly durationMs?: number;
}

export interface ToastQueueSnapshot extends ControllerSnapshot {
  readonly kind: "toast-queue";
  readonly items: readonly ToastQueueItem[];
  readonly maxItems: number;
  /** Number of items removed since construction, including expiration. */
  readonly dismissed: number;
  /** Number of oldest items evicted to satisfy `maxItems`. */
  readonly evicted: number;
}

type ToastQueueCommand =
  | Readonly<{
      readonly kind: "dismiss";
      readonly commandId: string;
      readonly id?: string;
      readonly index?: number;
    }>
  | Readonly<{ readonly kind: "clear"; readonly commandId: string }>;

interface ToastQueueTimerPlanEntry {
  readonly id: string;
  readonly timer: ToastQueueTimer;
  fired: boolean;
  installed: boolean;
}

/**
 * Bounded notification state with deterministic lifecycle operations. Hosts can
 * inject a scheduler for automatic expiration; omitting a timeout leaves an
 * item visible until an explicit dismissal.
 */
export class ToastQueueController extends ControllerBase<ToastQueueSnapshot> {
  readonly #scheduler: ToastQueueScheduler;
  readonly #defaultTimeoutMs: number | undefined;
  readonly #timers = new Map<string, ToastQueueTimer>();

  constructor(options: ToastQueueControllerOptions = {}) {
    const maxItems = boundedMaximum(options.maxItems ?? DEFAULT_TOAST_QUEUE_ITEMS);
    const normalized = retainNewest(normalizeItems(options.items ?? []), maxItems);
    const defaultTimeoutMs = optionalTimeout(options.timeoutMs ?? options.durationMs);
    super(
      Object.freeze({
        kind: "toast-queue" as const,
        revision: 0n,
        status: "active" as const,
        items: normalized.items,
        maxItems,
        dismissed: 0,
        evicted: normalized.evicted,
      }),
    );
    this.#scheduler = options.scheduler ?? defaultScheduler;
    this.#defaultTimeoutMs = defaultTimeoutMs;
    this.reconcileTimers();
  }

  /** Add one or more notifications, evicting the oldest items at capacity. */
  enqueue(item: ToastQueueItem): ControllerResult<ToastQueueSnapshot>;
  enqueue(items: readonly ToastQueueItem[]): ControllerResult<ToastQueueSnapshot>;
  enqueue(
    itemOrItems: ToastQueueItem | readonly ToastQueueItem[],
  ): ControllerResult<ToastQueueSnapshot> {
    const active = this.active("toast-queue.enqueue");
    if (!active.ok) return active;
    const candidates = Array.isArray(itemOrItems) ? itemOrItems : [itemOrItems];
    if (candidates.length === 0) return success(this.snapshot);
    try {
      const normalized = normalizeItems(candidates);
      const ids = new Set<string>(this.snapshot.items.map((item) => item.id));
      for (const item of normalized) {
        if (ids.has(item.id)) throw new Error("duplicate toast ID");
        ids.add(item.id);
      }
      const retained = retainNewest(
        [...this.snapshot.items, ...normalized],
        this.snapshot.maxItems,
      );
      const evicted = this.snapshot.evicted + retained.evicted;
      const timerPlan = this.prepareTimers(retained.items, false);
      const result = this.commitSnapshot(retained.items, this.snapshot.dismissed, evicted);
      if (!result.ok) {
        this.cancelCreatedTimers(timerPlan);
        return result;
      }
      return this.installTimers(timerPlan.timers) ? success(this.snapshot) : result;
    } catch (cause: unknown) {
      return failure(
        invalidInput(
          "toast-queue.enqueue",
          describeCause(cause),
          "unique notifications with bounded text and IDs",
        ),
      );
    }
  }

  /** Replace the queue atomically, retaining the newest items at capacity. */
  replace(items: readonly ToastQueueItem[]): ControllerResult<ToastQueueSnapshot> {
    const active = this.active("toast-queue.replace");
    if (!active.ok) return active;
    try {
      const retained = retainNewest(normalizeItems(items), this.snapshot.maxItems);
      const timerPlan = this.prepareTimers(retained.items, true);
      const result = this.commitSnapshot(
        retained.items,
        this.snapshot.dismissed,
        this.snapshot.evicted + retained.evicted,
      );
      if (!result.ok) {
        this.cancelCreatedTimers(timerPlan);
        return result;
      }
      return this.installTimers(timerPlan.timers) ? success(this.snapshot) : result;
    } catch (cause: unknown) {
      return failure(
        invalidInput(
          "toast-queue.replace",
          describeCause(cause),
          "unique notifications with bounded text and IDs",
        ),
      );
    }
  }

  /** Dismiss one notification by its stable caller-owned identity. */
  dismiss(id: string): ControllerResult<ToastQueueSnapshot> {
    const active = this.active("toast-queue.dismiss");
    if (!active.ok) return active;
    if (typeof id !== "string" || id.length === 0 || id.length > MAX_TOAST_QUEUE_ID_LENGTH) {
      return failure(invalidInput("toast-queue.dismiss", id, "a bounded toast ID"));
    }
    const index = this.snapshot.items.findIndex((item) => item.id === id);
    if (index < 0) return success(this.snapshot);
    return this.dismissIndex(index);
  }

  /** Dismiss the oldest visible notification, if one exists. */
  dismissOldest(): ControllerResult<ToastQueueSnapshot> {
    const active = this.active("toast-queue.dismiss-oldest");
    if (!active.ok) return active;
    return this.snapshot.items.length === 0 ? success(this.snapshot) : this.dismissIndex(0);
  }

  /** Remove all notifications while keeping the controller reusable. */
  clear(): ControllerResult<ToastQueueSnapshot> {
    const active = this.active("toast-queue.clear");
    if (!active.ok) return active;
    if (this.snapshot.items.length === 0) return success(this.snapshot);
    const result = this.commitSnapshot(
      [],
      this.snapshot.dismissed + this.snapshot.items.length,
      this.snapshot.evicted,
    );
    if (result.ok) this.reconcileTimers();
    return result;
  }

  override dispose(): ControllerResult<null> {
    for (const timer of this.#timers.values()) timer.cancel();
    this.#timers.clear();
    return super.dispose();
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<ToastQueueSnapshot>> {
    const active = this.active("toast-queue.dispatch");
    if (!active.ok) return active;
    const command = toastQueueCommand(input);
    if (!command.ok) return command;
    const before = this.snapshot.revision;
    const result =
      command.value.kind === "clear" ? this.clear() : this.dismissCommand(command.value);
    if (!result.ok) return result;
    return success(
      Object.freeze({
        commandId: command.value.commandId,
        changed: result.value.revision !== before,
        activated: command.value.kind === "dismiss" || command.value.kind === "clear",
        snapshot: result.value,
      }),
    );
  }

  private dismissCommand(
    command: Extract<ToastQueueCommand, { readonly kind: "dismiss" }>,
  ): ControllerResult<ToastQueueSnapshot> {
    if (command.id !== undefined) return this.dismiss(command.id);
    if (command.index !== undefined) {
      if (
        !isFiniteInteger(command.index) ||
        command.index < 0 ||
        command.index >= this.snapshot.items.length
      ) {
        return failure(
          invalidInput("toast-queue.dismiss", String(command.index), "an existing toast index"),
        );
      }
      return this.dismissIndex(command.index);
    }
    return this.dismissOldest();
  }

  private dismissIndex(index: number): ControllerResult<ToastQueueSnapshot> {
    const items = this.snapshot.items.slice();
    const removed = items[index];
    items.splice(index, 1);
    if (removed !== undefined) this.cancelTimer(removed.id);
    const result = this.commitSnapshot(items, this.snapshot.dismissed + 1, this.snapshot.evicted);
    if (result.ok) this.reconcileTimers();
    return result;
  }

  private expire(id: string): void {
    const index = this.snapshot.items.findIndex((item) => item.id === id);
    if (index < 0) return;
    const items = this.snapshot.items.slice();
    items.splice(index, 1);
    this.commitSnapshot(items, this.snapshot.dismissed + 1, this.snapshot.evicted);
    this.reconcileTimers();
  }

  private reconcileTimers(): void {
    const activeIds = new Set(this.snapshot.items.map((item) => item.id));
    for (const [id, timer] of this.#timers) {
      if (!activeIds.has(id)) {
        timer.cancel();
        this.#timers.delete(id);
      }
    }
    for (const item of this.snapshot.items) {
      if (this.#timers.has(item.id) || item.loading === true) continue;
      const timeoutMs = item.timeoutMs ?? item.durationMs ?? this.#defaultTimeoutMs;
      if (timeoutMs === undefined) continue;
      let scheduled: ToastQueueTimer | undefined;
      const token: ToastQueueTimer = {
        cancel: () => scheduled?.cancel(),
      };
      this.#timers.set(item.id, token);
      scheduled = this.#scheduler.schedule(() => {
        if (this.#timers.get(item.id) !== token) return;
        this.#timers.delete(item.id);
        this.expire(item.id);
      }, timeoutMs);
      // A synchronous scheduler may fire before schedule() returns. Do not
      // retain a handle for an entry that already expired or was replaced.
      if (this.#timers.get(item.id) !== token) scheduled.cancel();
    }
  }

  private prepareTimers(
    items: readonly ToastQueueItem[],
    reset: boolean,
  ): {
    readonly timers: ReadonlyMap<string, ToastQueueTimerPlanEntry>;
    readonly created: readonly ToastQueueTimerPlanEntry[];
  } {
    const timers = new Map<string, ToastQueueTimerPlanEntry>();
    const created: ToastQueueTimerPlanEntry[] = [];
    try {
      for (const item of items) {
        if (item.loading === true) continue;
        const timeoutMs = item.timeoutMs ?? item.durationMs ?? this.#defaultTimeoutMs;
        if (timeoutMs === undefined) continue;
        const existing = reset ? undefined : this.#timers.get(item.id);
        if (existing !== undefined) {
          timers.set(item.id, { id: item.id, timer: existing, fired: false, installed: true });
          continue;
        }
        let scheduled: ToastQueueTimer | undefined;
        const token: ToastQueueTimer = {
          cancel: () => scheduled?.cancel(),
        };
        const entry: ToastQueueTimerPlanEntry = {
          id: item.id,
          timer: token,
          fired: false,
          installed: false,
        };
        timers.set(item.id, entry);
        scheduled = this.#scheduler.schedule(() => {
          if (entry.fired) return;
          entry.fired = true;
          if (!entry.installed || this.#timers.get(item.id) !== token) return;
          this.#timers.delete(item.id);
          this.expire(item.id);
        }, timeoutMs);
        created.push(entry);
      }
    } catch (cause: unknown) {
      this.cancelCreatedTimers({ created });
      throw cause;
    }
    return { timers, created: Object.freeze(created) };
  }

  private installTimers(timers: ReadonlyMap<string, ToastQueueTimerPlanEntry>): boolean {
    let changed = false;
    for (const [id, timer] of this.#timers) {
      const next = timers.get(id);
      if (next === undefined || next.timer !== timer) timer.cancel();
    }
    this.#timers.clear();
    const expired: ToastQueueTimerPlanEntry[] = [];
    for (const [id, entry] of timers) {
      entry.installed = true;
      this.#timers.set(id, entry.timer);
      if (entry.fired) expired.push(entry);
    }
    for (const entry of expired) {
      if (this.#timers.get(entry.id) !== entry.timer) continue;
      const before = this.snapshot.revision;
      this.expire(entry.id);
      changed ||= this.snapshot.revision !== before;
      if (this.#timers.get(entry.id) === entry.timer) {
        entry.timer.cancel();
        this.#timers.delete(entry.id);
      }
    }
    return changed;
  }

  private cancelCreatedTimers(plan: {
    readonly created: readonly ToastQueueTimerPlanEntry[];
  }): void {
    for (const entry of plan.created) entry.timer.cancel();
  }

  private cancelTimer(id: string): void {
    const timer = this.#timers.get(id);
    if (timer === undefined) return;
    timer.cancel();
    this.#timers.delete(id);
  }

  private commitSnapshot(
    items: readonly ToastQueueItem[],
    dismissed: number,
    evicted: number,
  ): ControllerResult<ToastQueueSnapshot> {
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        items: Object.freeze(items.map((item) => Object.freeze({ ...item }))),
        dismissed,
        evicted,
      }),
    );
  }
}

function toastQueueCommand(input: ControllerInput): ControllerResult<ToastQueueCommand> {
  if (input.kind === "command") {
    if (input.commandId === "toast-queue.clear") {
      return success({ kind: "clear", commandId: input.commandId });
    }
    if (input.commandId === "toast-queue.dismiss" || input.commandId === "toast.dismiss") {
      if (input.text !== undefined || input.itemId !== undefined)
        return success(
          omitUndefined({
            kind: "dismiss",
            commandId: input.commandId,
            id: input.text ?? input.itemId,
          }),
        );
      return success(
        omitUndefined({ kind: "dismiss", commandId: input.commandId, index: input.index }),
      );
    }
    if (input.commandId === "toast-queue.dismiss-oldest") {
      return success({ kind: "dismiss", commandId: input.commandId });
    }
    return failure(invalidInput("toast-queue.command", input.commandId, "a toast queue command"));
  }
  if (input.kind === "keyboard") {
    if (input.key === "Escape")
      return success({ kind: "dismiss", commandId: "toast-queue.dismiss-oldest" });
    return failure(invalidInput("toast-queue.keyboard", input.key, "Escape"));
  }
  if (input.gesture === "activate" || input.gesture === "context") {
    return success(
      omitUndefined({
        kind: "dismiss",
        commandId: "toast-queue.dismiss",
        id: input.itemId,
        index: input.itemId === undefined ? input.index : undefined,
      }),
    );
  }
  return failure(invalidInput("toast-queue.pointer", input.gesture, "activate or context"));
}

function normalizeItems(items: readonly ToastQueueItem[]): readonly ToastQueueItem[] {
  const raw: unknown = items;
  if (!isReadonlyArray(raw)) throw new Error("toast items must be an array");
  if (raw.length > MAX_CONTROLLER_ITEMS) {
    throw new Error(`at most ${MAX_CONTROLLER_ITEMS} toast items are supported`);
  }
  const normalized: ToastQueueItem[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    const candidate = normalizeItem(item);
    if (ids.has(candidate.id)) throw new Error("duplicate toast ID");
    ids.add(candidate.id);
    normalized.push(candidate);
  }
  return Object.freeze(normalized);
}

function isReadonlyArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function normalizeItem(item: unknown): ToastQueueItem {
  if (!isRecord(item)) throw new Error("toast must be an object");
  const id = item.id;
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_TOAST_QUEUE_ID_LENGTH) {
    throw new Error("toast IDs must be non-empty and bounded");
  }
  const message = item.message;
  if (
    typeof message !== "string" ||
    message.length === 0 ||
    message.length > MAX_TOAST_QUEUE_MESSAGE_LENGTH
  ) {
    throw new Error("toast messages must be non-empty and bounded");
  }
  const title = item.title;
  if (
    title !== undefined &&
    (typeof title !== "string" || title.length > MAX_TOAST_QUEUE_TITLE_LENGTH)
  ) {
    throw new Error("toast titles must be bounded strings");
  }
  const description = item.description;
  if (
    description !== undefined &&
    (typeof description !== "string" || description.length > MAX_TOAST_QUEUE_DESCRIPTION_LENGTH)
  ) {
    throw new Error("toast descriptions must be bounded strings");
  }
  const tone = item.tone;
  if (tone !== undefined && !isTone(tone)) throw new Error("toast tone is not supported");
  const dismissible = item.dismissible;
  if (dismissible !== undefined && typeof dismissible !== "boolean") {
    throw new Error("toast dismissible must be a boolean");
  }
  const loading = item.loading;
  if (loading !== undefined && typeof loading !== "boolean") {
    throw new Error("toast loading must be a boolean");
  }
  const timeoutMs = optionalItemTimeout(item.timeoutMs, "timeoutMs");
  const durationMs = optionalItemTimeout(item.durationMs, "durationMs");
  return Object.freeze({
    id,
    message,
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    ...(tone === undefined ? {} : { tone }),
    ...(dismissible === undefined ? {} : { dismissible }),
    ...(loading === undefined ? {} : { loading }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(durationMs === undefined ? {} : { durationMs }),
  });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalItemTimeout(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new Error(`toast ${name} must be a number`);
  validateTimeout(value);
  return value;
}

function retainNewest(
  items: readonly ToastQueueItem[],
  maxItems: number,
): { readonly items: readonly ToastQueueItem[]; readonly evicted: number } {
  const evicted = Math.max(0, items.length - maxItems);
  return {
    items: Object.freeze(items.slice(evicted)),
    evicted,
  };
}

function boundedMaximum(value: number): number {
  if (!isFiniteInteger(value) || value < 1 || value > MAX_TOAST_QUEUE_ITEMS) {
    throw new Error(`maxItems must be between 1 and ${MAX_TOAST_QUEUE_ITEMS}`);
  }
  return value;
}

function optionalTimeout(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  validateTimeout(value);
  return value;
}

function validateTimeout(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_TOAST_QUEUE_TIMEOUT_MS) {
    throw new Error(`toast timeout must be between 0 and ${MAX_TOAST_QUEUE_TIMEOUT_MS}`);
  }
}

function isTone(value: unknown): value is ToastQueueTone {
  return value === "danger" || value === "info" || value === "success" || value === "warning";
}
