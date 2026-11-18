import {
  ControllerBase,
  ControllerInputError,
  invalidInput,
  isFiniteInteger,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
  MAX_CONTROLLER_ITEMS,
} from "./shared.ts";
import { success, failure } from "../runtime/result.ts";

export interface VirtualizationSnapshot extends ControllerSnapshot {
  readonly kind: "virtualization";
  readonly itemCount: number;
  readonly viewportSize: number;
  readonly overscan: number;
  readonly offset: number;
  /** Generation-bound direct child and row offsets from the latest native measurement. */
  readonly visibleChildAnchor: VirtualizationVisibleChildAnchor | null;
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

/** Generation-bound target identity from committed native scroll geometry. */
export interface VirtualizationMeasuredTarget {
  readonly node: string;
  readonly generation: string;
  readonly nativeNode: string;
}

/** Visible direct-child position measured for a scroll owner in one native commit. */
export interface VirtualizationVisibleChildAnchor {
  readonly child: VirtualizationMeasuredTarget;
  readonly intraChildRow: number;
  readonly viewportRow: number;
}

/** Public applied-commit fields needed to consume Rust-measured scroll geometry. */
export interface VirtualizationMeasuredCommit {
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
  readonly geometry?: Readonly<{
    readonly witness?: Readonly<{
      readonly transaction: string;
      readonly sessionGeneration: string;
      readonly sceneRevision: string;
      readonly rootEpoch: string;
      readonly columns: number;
      readonly rows: number;
    }>;
    readonly placements: readonly Readonly<{
      readonly node: string;
      readonly generation: string;
      readonly nativeNode: string;
      readonly owner?: string | null;
      readonly nativeOwner?: string | null;
      readonly visible?: boolean;
      readonly isOverlay?: boolean;
      readonly rect?: Readonly<{ readonly row?: number; readonly height: number }>;
      readonly contentRect: Readonly<{ readonly row?: number; readonly height: number }>;
      readonly scrollExtent: Readonly<{ readonly height: number }>;
      readonly scrollOffset: Readonly<{ readonly rows: number }>;
      readonly visibleChildAnchor?: VirtualizationVisibleChildAnchor | null;
    }>[];
  }>;
}

/** Additional boundary evidence returned by a scroll dispatch. */
export interface VirtualizationDispatch extends ControllerDispatch<VirtualizationSnapshot> {
  /** Portion of a requested scroll delta consumed by this viewport. */
  readonly consumedDelta: number;
  /** Portion that a nested parent may handle after this viewport reaches an edge. */
  readonly remainingDelta: number;
}

export class VirtualizationController extends ControllerBase<VirtualizationSnapshot> {
  #lastMeasuredCommit: VirtualizationCommitCursor | undefined;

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

  /**
   * Synchronize from a fresh, generation-bound native applied commit for the
   * owning ScrollArea's canonical numeric node id.
   */
  syncMeasuredCommit(
    commit: VirtualizationMeasuredCommit,
    target: VirtualizationMeasuredTarget,
    ownerNode: string,
  ): ControllerResult<VirtualizationSnapshot> {
    const active = this.active("virtualization.measure");
    if (!active.ok) return active;
    const measured = measuredCommitState(commit, target, ownerNode);
    if (!measured.ok) return measured;
    const previousCommit = this.#lastMeasuredCommit;
    if (previousCommit !== undefined) {
      const freshness = measuredCommitFreshness(measured.value, previousCommit);
      if (!freshness.ok) return freshness;
      if (freshness.value === "duplicate") {
        return success(this.snapshot);
      }
    }
    const { itemCount, viewportSize, offset, visibleChildAnchor } = measured.value;
    const next =
      itemCount === this.snapshot.itemCount &&
      viewportSize === this.snapshot.viewportSize &&
      offset === this.snapshot.offset &&
      sameVisibleChildAnchor(visibleChildAnchor, this.snapshot.visibleChildAnchor)
        ? success(this.snapshot)
        : this.commit(this.nextVirtualState(offset, viewportSize, itemCount, visibleChildAnchor));
    if (next.ok) this.#lastMeasuredCommit = measured.value;
    return next;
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
    visibleChildAnchor: VirtualizationVisibleChildAnchor | null = null,
  ): VirtualizationSnapshot {
    return virtualSnapshot(
      itemCount,
      viewportSize,
      this.snapshot.overscan,
      offset,
      this.nextRevision(),
      visibleChildAnchor,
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

interface VirtualizationCommitCursor {
  readonly sessionGeneration: bigint;
  readonly rootEpoch: bigint;
  readonly sceneRevision: bigint;
  readonly transaction: bigint;
  readonly target: VirtualizationMeasuredTarget;
  readonly itemCount: number;
  readonly viewportSize: number;
  readonly offset: number;
  readonly visibleChildAnchor: VirtualizationVisibleChildAnchor | null;
}

const MAX_NATIVE_UINT64 = (1n << 64n) - 1n;

function measuredCommitIdentity(
  commit: VirtualizationMeasuredCommit,
): Pick<
  VirtualizationCommitCursor,
  "sessionGeneration" | "rootEpoch" | "sceneRevision" | "transaction"
> | null {
  const sessionGeneration = nativeUint64(commit.sessionGeneration);
  const rootEpoch = nativeUint64(commit.rootEpoch);
  const sceneRevision = nativeUint64(commit.sceneRevision);
  const transaction = nativeUint64(commit.transaction);
  if (
    sessionGeneration === null ||
    rootEpoch === null ||
    sceneRevision === null ||
    transaction === null
  ) {
    return null;
  }
  return { sessionGeneration, rootEpoch, sceneRevision, transaction };
}

function nativeUint64(value: unknown): bigint | null {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 20 ||
    !/^(?:0|[1-9]\d*)$/u.test(value)
  ) {
    return null;
  }
  const parsed = BigInt(value);
  return parsed <= MAX_NATIVE_UINT64 ? parsed : null;
}

function measuredCommitState(
  commit: VirtualizationMeasuredCommit,
  target: VirtualizationMeasuredTarget,
  ownerNode: string,
): ControllerResult<VirtualizationCommitCursor> {
  const geometry = measuredCommitGeometry(commit);
  if (geometry === null) {
    return failure(
      invalidInput("virtualization.measure", commit.transaction, "a witness-matched native commit"),
    );
  }
  const identity = measuredCommitIdentity(commit);
  if (identity === null) {
    return failure(
      invalidInput(
        "virtualization.measure",
        commit.transaction,
        "a bounded native commit identity",
      ),
    );
  }
  if (!isMeasuredTarget(target)) {
    return failure(invalidInput("virtualization.measure", "invalid target", "a native target"));
  }
  if (nativeUint64(ownerNode) === null) {
    return failure(
      invalidInput(
        "virtualization.measure",
        ownerNode,
        "a canonical unsigned numeric ScrollArea node id",
      ),
    );
  }
  if (target.node !== ownerNode) {
    return failure(
      invalidInput(
        "virtualization.measure",
        target.node,
        "the measured placement owned by this ScrollArea",
      ),
    );
  }
  const placement = geometry.placements.find((candidate) => sameMeasuredTarget(candidate, target));
  if (placement === undefined) {
    return failure(
      invalidInput(
        "virtualization.measure",
        target.nativeNode,
        "the measured placement matching its generation-bound target",
      ),
    );
  }
  return measuredPlacementState(identity, target, placement, geometry.placements);
}

function measuredCommitGeometry(
  commit: VirtualizationMeasuredCommit,
): NonNullable<VirtualizationMeasuredCommit["geometry"]> | null {
  const geometry = commit.geometry;
  const witness = geometry?.witness;
  if (
    geometry === undefined ||
    witness === undefined ||
    !isSafePositiveInteger(commit.columns) ||
    !isSafePositiveInteger(commit.rows) ||
    witness.transaction !== commit.transaction ||
    witness.sessionGeneration !== commit.sessionGeneration ||
    witness.sceneRevision !== commit.sceneRevision ||
    witness.rootEpoch !== commit.rootEpoch ||
    witness.columns !== commit.columns ||
    witness.rows !== commit.rows
  ) {
    return null;
  }
  const placements: unknown = geometry.placements;
  return Array.isArray(placements) ? geometry : null;
}

function isMeasuredTarget(value: unknown): value is VirtualizationMeasuredTarget {
  if (
    value === null ||
    typeof value !== "object" ||
    !("node" in value) ||
    !("generation" in value) ||
    !("nativeNode" in value)
  ) {
    return false;
  }
  const node = nativeUint64(value.node);
  const generation = nativeUint64(value.generation);
  const nativeNode = nativeUint64(value.nativeNode);
  return (
    node !== null &&
    node !== 0n &&
    generation !== null &&
    generation !== 0n &&
    nativeNode !== null &&
    nativeNode !== 0n
  );
}

function measuredPlacementState(
  identity: Pick<
    VirtualizationCommitCursor,
    "sessionGeneration" | "rootEpoch" | "sceneRevision" | "transaction"
  >,
  target: VirtualizationMeasuredTarget,
  placement: NonNullable<VirtualizationMeasuredCommit["geometry"]>["placements"][number],
  placements: NonNullable<VirtualizationMeasuredCommit["geometry"]>["placements"],
): ControllerResult<VirtualizationCommitCursor> {
  const itemCount = placement.scrollExtent.height;
  const viewportSize = placement.contentRect.height;
  const requestedOffset = placement.scrollOffset.rows;
  if (!isFiniteInteger(itemCount) || itemCount < 0 || itemCount > MAX_CONTROLLER_ITEMS) {
    return failure(
      invalidInput("virtualization.measure", String(itemCount), "a bounded measured cell extent"),
    );
  }
  if (!isSafePositiveInteger(viewportSize) || viewportSize > MAX_CONTROLLER_ITEMS) {
    return failure(
      invalidInput("virtualization.measure", String(viewportSize), "a bounded viewport height"),
    );
  }
  if (!Number.isSafeInteger(requestedOffset) || requestedOffset < 0) {
    return failure(
      invalidInput("virtualization.measure", String(requestedOffset), "a bounded anchor row"),
    );
  }
  const visibleChildAnchor = measuredVisibleChildAnchor(placement, placements, viewportSize);
  if (!visibleChildAnchor.ok) return visibleChildAnchor;
  return success({
    ...identity,
    target: Object.freeze({ ...target }),
    itemCount,
    viewportSize,
    offset: clampOffset(requestedOffset, itemCount, viewportSize),
    visibleChildAnchor: visibleChildAnchor.value,
  });
}

function measuredVisibleChildAnchor(
  owner: NonNullable<VirtualizationMeasuredCommit["geometry"]>["placements"][number],
  placements: NonNullable<VirtualizationMeasuredCommit["geometry"]>["placements"],
  viewportSize: number,
): ControllerResult<VirtualizationVisibleChildAnchor | null> {
  const candidate = owner.visibleChildAnchor;
  if (candidate === undefined || candidate === null) return success(null);
  if (
    typeof candidate !== "object" ||
    !isMeasuredTarget(candidate.child) ||
    !Number.isSafeInteger(candidate.intraChildRow) ||
    candidate.intraChildRow < 0 ||
    !Number.isSafeInteger(candidate.viewportRow) ||
    candidate.viewportRow < 0 ||
    candidate.viewportRow >= viewportSize
  ) {
    return failure(
      invalidInput("virtualization.measure", owner.node, "a bounded visible direct-child anchor"),
    );
  }
  const child = placements.find((placement) => sameMeasuredTarget(placement, candidate.child));
  if (
    child === undefined ||
    child.rect === undefined ||
    child.rect.row === undefined ||
    owner.contentRect.row === undefined
  ) {
    return failure(
      invalidInput(
        "virtualization.measure",
        candidate.child.nativeNode,
        "the visible direct child bound to this native scroll owner",
      ),
    );
  }
  const childAnchorRow = child.rect.row + candidate.intraChildRow;
  const ownerAnchorRow = owner.contentRect.row + candidate.viewportRow;
  if (
    typeof owner.isOverlay !== "boolean" ||
    owner.isOverlay !== child.isOverlay ||
    !owner.visible ||
    !child.visible ||
    child.owner !== owner.node ||
    child.nativeOwner !== owner.nativeNode ||
    !isSafePositiveInteger(child.rect.height) ||
    candidate.intraChildRow >= child.rect.height ||
    !Number.isSafeInteger(child.rect.row) ||
    !Number.isSafeInteger(owner.contentRect.row) ||
    !Number.isSafeInteger(childAnchorRow) ||
    !Number.isSafeInteger(ownerAnchorRow) ||
    childAnchorRow !== ownerAnchorRow
  ) {
    return failure(
      invalidInput(
        "virtualization.measure",
        candidate.child.nativeNode,
        "the visible direct child bound to this native scroll owner",
      ),
    );
  }
  return success(
    Object.freeze({
      child: Object.freeze({ ...candidate.child }),
      intraChildRow: candidate.intraChildRow,
      viewportRow: candidate.viewportRow,
    }),
  );
}

function sameMeasuredTarget(
  left: Readonly<{
    readonly node: string;
    readonly generation: string;
    readonly nativeNode: string;
  }>,
  right: VirtualizationMeasuredTarget,
): boolean {
  return (
    left.node === right.node &&
    left.generation === right.generation &&
    left.nativeNode === right.nativeNode
  );
}

function measuredCommitFreshness(
  current: VirtualizationCommitCursor,
  previous: VirtualizationCommitCursor,
): ControllerResult<"fresh" | "duplicate"> {
  if (current.sessionGeneration < previous.sessionGeneration) {
    return staleMeasuredCommit(String(current.sessionGeneration));
  }
  if (current.sessionGeneration > previous.sessionGeneration) return success("fresh");
  if (current.rootEpoch < previous.rootEpoch) return staleMeasuredCommit(String(current.rootEpoch));
  if (current.rootEpoch > previous.rootEpoch) return success("fresh");
  if (!sameMeasuredTarget(current.target, previous.target)) {
    return staleMeasuredCommit(current.target.nativeNode);
  }
  if (
    current.sceneRevision < previous.sceneRevision ||
    current.transaction < previous.transaction
  ) {
    return staleMeasuredCommit(String(current.sceneRevision));
  }
  if (current.transaction !== previous.transaction) return success("fresh");
  if (
    current.sceneRevision !== previous.sceneRevision ||
    current.itemCount !== previous.itemCount ||
    current.viewportSize !== previous.viewportSize ||
    current.offset !== previous.offset ||
    !sameVisibleChildAnchor(current.visibleChildAnchor, previous.visibleChildAnchor)
  ) {
    return failure(
      invalidInput(
        "virtualization.measure",
        String(current.transaction),
        "an unchanged payload for an already-applied commit",
      ),
    );
  }
  return success("duplicate");
}

function sameVisibleChildAnchor(
  left: VirtualizationVisibleChildAnchor | null,
  right: VirtualizationVisibleChildAnchor | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    sameMeasuredTarget(left.child, right.child) &&
    left.intraChildRow === right.intraChildRow &&
    left.viewportRow === right.viewportRow
  );
}

function staleMeasuredCommit(received: string): ControllerResult<never> {
  return failure(
    invalidInput(
      "virtualization.measure",
      received,
      "a current commit for the bound session and scroll target",
    ),
  );
}

function virtualSnapshot(
  itemCount: number,
  viewportSize: number,
  overscan: number,
  offset: number,
  revision: bigint,
  visibleChildAnchor: VirtualizationVisibleChildAnchor | null = null,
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
    visibleChildAnchor,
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
