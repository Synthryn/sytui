import {
  ControllerBase,
  ControllerInputError,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
  MAX_CONTROLLER_ITEMS,
} from "./shared.ts";

export interface VirtualizationSnapshot extends ControllerSnapshot {
  readonly kind: "virtualization";
  readonly itemCount: number;
  readonly viewportSize: number;
  readonly overscan: number;
  readonly offset: number;
  /** Largest logical offset admitted by the current item and viewport extents. */
  readonly maxOffset: number;
  readonly start: number;
  readonly end: number;
  readonly canScrollUp: boolean;
  readonly canScrollDown: boolean;
}

export interface VirtualizationControllerOptions {
  readonly itemCount: number;
  readonly viewportSize: number;
  readonly overscan?: number;
  readonly offset?: number;
}

/** Vertical cell geometry measured by a committed native scroll placement. */
export interface VirtualizationMeasuredGeometry {
  readonly contentRect: Readonly<{ readonly height: number }>;
  readonly scrollExtent: Readonly<{ readonly height: number }>;
  readonly scrollOffset: Readonly<{ readonly rows: number }>;
}

/** Additional boundary evidence returned by a scroll dispatch. */
export interface VirtualizationDispatch extends ControllerDispatch<VirtualizationSnapshot> {
  /** Portion of a requested scroll delta consumed by this viewport. */
  readonly consumedDelta: number;
  /** Portion that a nested parent may handle after this viewport reaches an edge. */
  readonly remainingDelta: number;
}

export class VirtualizationController extends ControllerBase<VirtualizationSnapshot> {
  constructor(options: VirtualizationControllerOptions) {
    const itemCount = boundedCount(options.itemCount, "itemCount");
    const viewportSize = positiveBoundedCount(options.viewportSize, "viewportSize");
    const overscan = boundedCount(options.overscan ?? 2, "overscan");
    const requestedOffset = options.offset ?? 0;
    if (!Number.isSafeInteger(requestedOffset) || requestedOffset < 0) {
      throw new ControllerInputError("offset must be a bounded non-negative integer");
    }
    const offset = clampOffset(requestedOffset, itemCount, viewportSize);
    super(virtualSnapshot(itemCount, viewportSize, overscan, offset, 0n));
  }

  resize(viewportSize: number): ControllerResult<VirtualizationSnapshot> {
    if (!isSafePositiveInteger(viewportSize))
      return failure(
        invalidInput("virtualization.resize", String(viewportSize), "a positive viewport size"),
      );
    const offset = clampOffset(this.snapshot.offset, this.snapshot.itemCount, viewportSize);
    if (offset === this.snapshot.offset && viewportSize === this.snapshot.viewportSize) {
      return success(this.snapshot);
    }
    return this.commit(this.nextVirtualState(offset, viewportSize));
  }

  /** Synchronize cell rows and the Rust-retained anchor from committed geometry. */
  syncMeasuredGeometry(
    geometry: VirtualizationMeasuredGeometry,
  ): ControllerResult<VirtualizationSnapshot> {
    const itemCount = geometry.scrollExtent.height;
    const viewportSize = geometry.contentRect.height;
    const requestedOffset = geometry.scrollOffset.rows;
    if (!isFiniteInteger(itemCount) || itemCount < 0 || itemCount > MAX_CONTROLLER_ITEMS) {
      return failure(
        invalidInput(
          "virtualization.measure",
          String(itemCount),
          "a bounded non-negative measured cell extent",
        ),
      );
    }
    if (!isSafePositiveInteger(viewportSize) || viewportSize > MAX_CONTROLLER_ITEMS) {
      return failure(
        invalidInput(
          "virtualization.measure",
          String(viewportSize),
          "a bounded positive measured viewport height",
        ),
      );
    }
    if (!Number.isSafeInteger(requestedOffset) || requestedOffset < 0) {
      return failure(
        invalidInput(
          "virtualization.measure",
          String(requestedOffset),
          "a bounded non-negative measured anchor row",
        ),
      );
    }
    const offset = clampOffset(requestedOffset, itemCount, viewportSize);
    if (
      itemCount === this.snapshot.itemCount &&
      viewportSize === this.snapshot.viewportSize &&
      offset === this.snapshot.offset
    ) {
      return success(this.snapshot);
    }
    return this.commit(this.nextVirtualState(offset, viewportSize, itemCount));
  }

  scrollTo(offset: number): ControllerResult<VirtualizationSnapshot> {
    if (!Number.isSafeInteger(offset))
      return failure(invalidInput("virtualization.scroll", String(offset), "an integer offset"));
    const nextOffset = clampOffset(offset, this.snapshot.itemCount, this.snapshot.viewportSize);
    if (nextOffset === this.snapshot.offset) return success(this.snapshot);
    return this.commit(this.nextVirtualState(nextOffset, this.snapshot.viewportSize));
  }

  scrollBy(delta: number): ControllerResult<VirtualizationSnapshot> {
    if (!Number.isSafeInteger(delta)) {
      return failure(invalidInput("virtualization.scroll", String(delta), "an integer delta"));
    }
    return this.scrollTo(safeAdd(this.snapshot.offset, delta));
  }

  /** Alias for callers that treat the offset as controlled state. */
  setOffset(offset: number): ControllerResult<VirtualizationSnapshot> {
    return this.scrollTo(offset);
  }

  /** Move by one logical page without exposing presentation-specific scrollbars. */
  pageUp(): ControllerResult<VirtualizationSnapshot> {
    return this.scrollTo(this.snapshot.offset - this.snapshot.viewportSize);
  }

  pageDown(): ControllerResult<VirtualizationSnapshot> {
    return this.scrollTo(this.snapshot.offset + this.snapshot.viewportSize);
  }

  home(): ControllerResult<VirtualizationSnapshot> {
    return this.scrollTo(0);
  }

  end(): ControllerResult<VirtualizationSnapshot> {
    return this.scrollTo(this.snapshot.maxOffset);
  }

  /** Reveal one logical item while preserving the smallest necessary offset. */
  reveal(index: number): ControllerResult<VirtualizationSnapshot> {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.snapshot.itemCount) {
      return failure(
        invalidInput("virtualization.reveal", String(index), "an existing item index"),
      );
    }
    const target =
      index < this.snapshot.offset
        ? index
        : index >= this.snapshot.offset + this.snapshot.viewportSize
          ? index - this.snapshot.viewportSize + 1
          : this.snapshot.offset;
    return this.scrollTo(target);
  }

  dispatch(input: ControllerInput): ControllerResult<VirtualizationDispatch> {
    const active = this.active("virtualization.dispatch");
    if (!active.ok) return active;
    const command = virtualizationCommand(input);
    if (!command.ok) return command;
    if (command.value.kind === "resize") {
      const previousRevision = this.snapshot.revision;
      const resized = this.resize(command.value.value);
      if (!resized.ok) return resized;
      return success(
        Object.freeze({
          commandId: "virtualization.resize",
          changed: resized.value.revision !== previousRevision,
          activated: false,
          snapshot: resized.value,
          consumedDelta: 0,
          remainingDelta: 0,
        }),
      );
    }
    const previous = this.snapshot.offset;
    const delta =
      command.value.kind === "page"
        ? command.value.direction * this.snapshot.viewportSize
        : command.value.kind === "home"
          ? -this.snapshot.offset
          : command.value.kind === "end"
            ? this.snapshot.maxOffset - this.snapshot.offset
            : command.value.delta;
    const offset = clampOffset(
      safeAdd(previous, delta),
      this.snapshot.itemCount,
      this.snapshot.viewportSize,
    );
    const consumedDelta = offset - previous;
    const remainingDelta =
      command.value.kind === "scroll" || command.value.kind === "page" ? delta - consumedDelta : 0;
    const scrolled =
      offset === previous
        ? success(this.snapshot)
        : this.commit(this.nextVirtualState(offset, this.snapshot.viewportSize));
    if (!scrolled.ok) return scrolled;
    return success(
      Object.freeze({
        commandId: command.value.commandId,
        changed: consumedDelta !== 0,
        activated: false,
        snapshot: scrolled.value,
        consumedDelta,
        remainingDelta,
      }),
    );
  }

  private nextVirtualState(
    offset: number,
    viewportSize: number,
    itemCount = this.snapshot.itemCount,
  ): VirtualizationSnapshot {
    return virtualSnapshot(
      itemCount,
      viewportSize,
      this.snapshot.overscan,
      offset,
      this.nextRevision(),
    );
  }
}

function boundedCount(value: number, label: string): number {
  if (!isFiniteInteger(value) || value < 0 || value > MAX_CONTROLLER_ITEMS) {
    throw new ControllerInputError(`${label} must be a bounded non-negative integer`);
  }
  return value;
}

function positiveBoundedCount(value: number, label: string): number {
  if (!isSafePositiveInteger(value) || value > MAX_CONTROLLER_ITEMS) {
    throw new ControllerInputError(`${label} must be a bounded positive integer`);
  }
  return value;
}

function isSafePositiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function clampOffset(offset: number, itemCount: number, viewportSize: number): number {
  return Math.min(Math.max(0, offset), Math.max(0, itemCount - viewportSize));
}

function safeAdd(left: number, right: number): number {
  if (right > 0 && left > Number.MAX_SAFE_INTEGER - right) return Number.MAX_SAFE_INTEGER;
  if (right < 0 && left < Number.MIN_SAFE_INTEGER - right) return Number.MIN_SAFE_INTEGER;
  return left + right;
}

type VirtualizationCommand =
  | Readonly<{ readonly kind: "scroll"; readonly commandId: string; readonly delta: number }>
  | Readonly<{
      readonly kind: "page";
      readonly commandId: string;
      readonly direction: -1 | 1;
    }>
  | Readonly<{ readonly kind: "home"; readonly commandId: string }>
  | Readonly<{ readonly kind: "end"; readonly commandId: string }>
  | Readonly<{ readonly kind: "resize"; readonly value: number }>;

function virtualSnapshot(
  itemCount: number,
  viewportSize: number,
  overscan: number,
  offset: number,
  revision: bigint,
): VirtualizationSnapshot {
  const maxOffset = Math.max(0, itemCount - viewportSize);
  return Object.freeze({
    kind: "virtualization" as const,
    revision,
    status: "active" as const,
    itemCount,
    viewportSize,
    overscan,
    offset,
    maxOffset,
    start: Math.max(0, offset - overscan),
    end: Math.min(itemCount, offset + viewportSize + overscan),
    canScrollUp: offset > 0,
    canScrollDown: offset < maxOffset,
  });
}

function virtualizationCommand(input: ControllerInput): ControllerResult<VirtualizationCommand> {
  if (input.kind === "command") {
    if (input.commandId === "virtualization.scroll") {
      const amount = input.amount ?? 0;
      if (!Number.isSafeInteger(amount) || amount === 0)
        return failure(
          invalidInput("virtualization.command", String(amount), "a non-zero integer amount"),
        );
      return success({ kind: "scroll", commandId: input.commandId, delta: amount });
    }
    if (input.commandId === "virtualization.resize" && input.amount !== undefined) {
      return success({ kind: "resize", value: input.amount });
    }
    if (input.commandId === "virtualization.page-up")
      return success({ kind: "page", commandId: input.commandId, direction: -1 });
    if (input.commandId === "virtualization.page-down")
      return success({ kind: "page", commandId: input.commandId, direction: 1 });
    if (input.commandId === "virtualization.home")
      return success({ kind: "home", commandId: input.commandId });
    if (input.commandId === "virtualization.end")
      return success({ kind: "end", commandId: input.commandId });
    return failure(
      invalidInput("virtualization.command", input.commandId, "a virtualization command"),
    );
  }
  if (input.kind === "keyboard") {
    if (input.key === "ArrowDown" || input.key === "j")
      return success({ kind: "scroll", commandId: "virtualization.scroll", delta: 1 });
    if (input.key === "ArrowUp" || input.key === "k")
      return success({ kind: "scroll", commandId: "virtualization.scroll", delta: -1 });
    if (input.key === "PageDown")
      return success({ kind: "page", commandId: "virtualization.page-down", direction: 1 });
    if (input.key === "PageUp")
      return success({ kind: "page", commandId: "virtualization.page-up", direction: -1 });
    if (input.key === "Home") return success({ kind: "home", commandId: "virtualization.home" });
    if (input.key === "End") return success({ kind: "end", commandId: "virtualization.end" });
    return failure(
      invalidInput(
        "virtualization.keyboard",
        input.key,
        "ArrowUp, ArrowDown, PageUp, PageDown, Home, or End",
      ),
    );
  }
  if (input.gesture === "scroll") {
    if (input.deltaColumn !== undefined && input.deltaColumn !== 0) {
      return failure(
        invalidInput("virtualization.pointer", String(input.deltaColumn), "a vertical wheel delta"),
      );
    }
    const delta = input.delta ?? input.deltaRow ?? 0;
    if (!Number.isSafeInteger(delta) || delta === 0)
      return failure(
        invalidInput("virtualization.pointer", String(delta), "a non-zero integer delta"),
      );
    if (input.phase !== undefined && input.phase !== "wheel") {
      return failure(invalidInput("virtualization.pointer", input.phase, "a wheel phase"));
    }
    return success({ kind: "scroll", commandId: "virtualization.scroll", delta });
  }
  return failure(invalidInput("virtualization.pointer", input.gesture, "scroll"));
}
