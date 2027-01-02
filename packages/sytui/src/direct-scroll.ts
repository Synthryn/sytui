import type {
  NativeGeometryPlacement,
  NativeScrollCommand,
  NativeScrollInput,
} from "./host/index.ts";
import { framesChanged, keepsWidths } from "./host/commit-places.ts";
import {
  overflowingPlacements,
  portsByFrame,
  type PlacementIdentity,
  type PlacementItems,
} from "./host/placement-items.ts";
import { PlacementList, placementsOf } from "./host/placement-list.ts";
import { positionIndex, type PositionIndex } from "./runtime/incremental-index.ts";
import { carried, listEdit, merged } from "./runtime/list-edit.ts";
import type {
  DirectInstance,
  DirectRect,
  DirectScrollInfo,
  DirectScrollInsets,
  DirectScrollIntoViewOptions,
  PointerPlace,
  PointerPoint,
} from "./react/index.ts";
import type {
  TextSelectionScrollArea,
  TextSelectionScroller,
} from "./controllers/text-selection-scroll.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";

/** What scrolling reads of an accepted commit. */
interface ScrollGeometry {
  readonly geometry?: { readonly placements: readonly NativeGeometryPlacement[] } | undefined;
}

/** What is asked of the engine, before it is stamped with its time and scope. */
type Gesture = Omit<NativeScrollCommand, "atMillis" | "scope">;

/** A move that shows an element: where one container goes on each axis it has to move. */
interface RevealMove {
  readonly scroller: bigint;
  readonly row?: number;
  readonly column?: number;
}

export interface DirectScrollOptions {
  readonly graph: Pick<DirectInteractionGraph, "topModal">;
  /** Asks for the frame that carries queued gestures to Rust, which owns container choice, rows and glides. */
  readonly requestFrame?: () => void;
  readonly feel?: ScrollFeel;
  /** Told of every scroll as it is asked for, with which containers it may move. */
  readonly onRequest?: (moves: (container: bigint) => boolean) => void;
}

/** The clock and constants of the feel of scrolling; Rust applies them, tests inject their own. */
export interface ScrollFeel {
  /** Milliseconds on a monotonic clock stamped on each gesture; default `performance.now`. */
  readonly now?: () => number;
  /** Rows of a lone wheel notch; 1 turns acceleration off. Rust's default is 3. */
  readonly notchRows?: number;
  /** Whether page, end, scrollbar and focus jumps glide. Rust's default is true. */
  readonly animate?: boolean;
}

/** Most gestures one frame carries; Rust refuses a commit with more (`MAX_SCROLL_COMMANDS`). */
const MAX_COMMANDS = 1024;
/** The engine's `NOTCH_GAP_MICROS`: wheel reports closer than this are one stream. */
const NOTCH_GAP_MS = 32;
/** The most reports one notch sends (Ghostty sends three). */
const NOTCH_REPORTS = 3;
/** The engine's `DEFAULT_NOTCH_ROWS`, and the columns it moves for a row. */
const NOTCH_ROWS = 3;
const COLUMNS_PER_ROW = 2;
/** An offset past any end: the engine brings it back to the end of the frame that carries it. */
const FURTHEST = 2 ** 31 - 1;

export interface DirectScroll {
  /** Records the accepted commit's geometry, the only source of scroll extents and offsets. */
  accept(commit: ScrollGeometry | null): void;
  /** The containers whose scroll offset the last accepted commit moved: what was planned from their rows is stale. */
  scrolled(): readonly string[];
  /** Whether the last accepted commit left every node as wide as it was. */
  keptWidths(): boolean;
  /** Queues a wheel report of `delta` rows (columns on `axis: "x"`) over `node`; Rust picks the container, the notch and the glide. */
  wheel(node: bigint, delta: number, at?: number, axis?: "x"): void;
  /** Queues the scroll a plain navigation key performs from `node`; false when the key is no scroll key or no container at or above `node` can move that way, so it stays free. */
  key(node: bigint, key: string): boolean;
  /** `key` on the page: the largest container that scrolls, inside the open modal. */
  pageKey(key: string): boolean;
  /** Queues a move of exactly the container `node` to the row (the column on `axis: "x"`) `offset`, gliding when `smooth`; false when `node` is not a placed container that can move there. */
  scrollContainer(node: bigint, offset: number, smooth: boolean, axis?: "x"): boolean;
  /**
   * The moves that show `node`, from the last accepted commit: each scrolling container around it,
   * innermost first, with where to move it; "unplaced" when the commit did not place `node`.
   */
  reveal(node: bigint, options: DirectScrollIntoViewOptions): readonly RevealMove[] | "unplaced";
  /** A plain `scrollTo` of exactly the container `node` along `axis`: it supersedes the queued moves. */
  supersede(node: bigint, axis?: "x"): void;
  /** A plain scroll of exactly the container `node` to its end along `axis`, as the frame that carries it lays it out. */
  scrollToEnd(node: bigint, axis?: "x"): void;
  /** Hands the queued gestures (and the configured feel) to the next commit context; undefined when there is nothing to say. */
  take(): NativeScrollInput | undefined;
  /** Queues the gestures of a frame that was never sent again, ahead of the ones made since. */
  giveBack(scroll: NativeScrollInput): void;
  /** The border box of a node in the last accepted commit, or null when that commit did not place it. */
  rect(node: bigint): DirectRect | null;
  shownRects(instances: readonly DirectInstance[]): readonly DirectRect[];
  /** The border box of a node and a pointer, to the pixel where both are known to it, or null when that commit did not place the node. */
  place(node: bigint, point: PointerPoint): PointerPlace | null;
  /** The size of a node's content box (inside border and padding) in the last accepted commit, or null. */
  contentSize(node: bigint): { readonly width: number; readonly height: number } | null;
  /** The scroll offset and extent of a node in the last accepted commit, or null when that commit did not place it. */
  scrollInfo(node: bigint): DirectScrollInfo | null;
  /** The content box of a node in the last accepted commit, or null. */
  contentRect(node: bigint): DirectRect | null;
  /** The containers a selection drag can scroll, from the last accepted commit. */
  readonly selectionScroller: TextSelectionScroller;
}

/** How long the event loop has been idle; undefined in runtimes without it and under faked clocks, whose method answers nothing. */
function loopIdle(): number | undefined {
  const use = performance.eventLoopUtilization?.() as { readonly idle: number } | undefined;
  return use?.idle;
}

/** What a plain navigation key asks of a container; semantic events say `ArrowDown`, parser records `down`. */
function keyCommand(key: string): {
  readonly kind: "line" | "page" | "home" | "end";
  readonly amount: number;
  readonly axis?: "x";
} | null {
  switch (key.toLowerCase().replace(/^arrow/u, "")) {
    case "up":
      return { kind: "line", amount: -1 };
    case "down":
      return { kind: "line", amount: 1 };
    case "left":
      return { kind: "line", amount: -1, axis: "x" };
    case "right":
      return { kind: "line", amount: 1, axis: "x" };
    case "pageup":
      return { kind: "page", amount: -1 };
    case "pagedown":
      return { kind: "page", amount: 1 };
    case "home":
      return { kind: "home", amount: 0 };
    case "end":
      return { kind: "end", amount: 0 };
    default:
      return null;
  }
}

class Scroll implements DirectScroll {
  readonly #graph: Pick<DirectInteractionGraph, "topModal">;
  readonly #onRequest: DirectScrollOptions["onRequest"];
  readonly #requestFrame: (() => void) | undefined;
  readonly #feel: ScrollFeel | undefined;
  readonly #now: () => number;
  readonly #gestureClock: (() => number) | undefined;
  #placements = PlacementList.of([]);
  readonly #byNode = positionIndex(
    (items: PlacementItems, position) => items.identityAt(position),
    (placement) => placement.nativeNode,
    false,
  );
  /**
   * Where each node stands in `#placements`: built on the first read, then led from commit to
   * commit. A scroll leaves it, for the list of records stays the same.
   */
  #positions: PositionIndex<PlacementIdentity, string> | null = null;
  #commands: NativeScrollCommand[] = [];
  /** What went out since the last accepted commit: its geometry does not show that yet. */
  #sent: readonly NativeScrollCommand[] = [];
  /** The last read that held wheel reports: when it arrived, how long the loop had idled by then, how many it held. */
  #read: { readonly at: number; readonly idle: number; reports: number } | undefined;
  /** The reads that arrived from a busy loop, by their time, with the time of the read before. */
  readonly #backlogs = new Map<number, number>();
  /** The last time given to a report of such a read. */
  #spreadTo = 0;
  /** One time for every wheel report routed in the same turn: they were read together. */
  #readAt: number | undefined;
  /** The fewest reports seen arriving alone, which is what one notch of this terminal sends. */
  #notchReports = NOTCH_REPORTS;
  #scrolled: readonly string[] = [];
  #keptWidths = false;

  readonly selectionScroller: TextSelectionScroller = {
    // The smallest scrollable box under the cell is the innermost one; its border and bar are of it.
    at: ({ column, row }) =>
      this.#overflowing()
        .filter((placement) => {
          const box = placement.clippedRect;
          return (
            box !== null &&
            column >= box.column &&
            column < box.column + box.width &&
            row >= box.row &&
            row < box.row + box.height
          );
        })
        .map(scrollArea)
        .toSorted((left, right) => left.width * left.height - right.width * right.height)[0] ??
      null,
    area: (node) => {
      const placement = this.#placed(node);
      return placement === undefined ? null : scrollArea(placement);
    },
    scrollBy: (node, rows) => {
      const placement = this.#placed(node);
      if (placement === undefined) return;
      // A box that only scripts scroll takes no line steps; nothing moves its content either.
      if (placement.scrollLocked?.rows === true)
        this.scrollContainer(BigInt(node), placement.scrollOffset.rows + rows, false);
      else this.#queue({ kind: "line", node, amount: rows }, undefined, node);
    },
  };

  constructor(options: DirectScrollOptions) {
    this.#graph = options.graph;
    this.#requestFrame = options.requestFrame;
    this.#onRequest = options.onRequest;
    this.#feel = options.feel;
    this.#now = options.feel?.now ?? (() => performance.now());
    this.#gestureClock = options.feel?.now;
  }

  accept(commit: ScrollGeometry | null): void {
    const placements = placementsOf(commit?.geometry) ?? PlacementList.of([]);
    this.#scrolled = scrolledNodes(this.#placements, placements);
    this.#keptWidths = keepsWidths(this.#placements.places, placements.places);
    this.#placements = placements;
    this.#sent = [];
    if (this.#positions !== null) this.#positions = this.#byNode(placements.items);
  }

  scrolled(): readonly string[] {
    return this.#scrolled;
  }

  keptWidths(): boolean {
    return this.#keptWidths;
  }

  supersede(node: bigint, axis?: "x"): void {
    this.#asked({ kind: "to", node: String(node) });
    this.#dropMoves(node, axis);
  }

  scrollToEnd(node: bigint, axis?: "x"): void {
    this.#dropMoves(node, axis);
    // Queued in the order things were asked: gestures made before it are overridden, later ones win.
    this.#queue(
      {
        kind: "to",
        node: String(node),
        amount: FURTHEST,
        smooth: false,
        ...(axis === undefined ? {} : { axis }),
      },
      undefined,
      String(node),
    );
  }

  #dropMoves(node: bigint, axis: "x" | undefined): void {
    this.#commands = this.#commands.filter(
      (command) => command.kind !== "to" || command.node !== String(node) || command.axis !== axis,
    );
  }

  take(): NativeScrollInput | undefined {
    const feel = this.#feel;
    if (feel === undefined && this.#commands.length === 0) return undefined;
    const commands = this.#spreadWheel(this.#commands);
    this.#commands = [];
    this.#sent = [...this.#sent, ...commands];
    return {
      ...(feel === undefined
        ? {}
        : {
            feel: {
              ...(feel.notchRows === undefined ? {} : { notchRows: feel.notchRows }),
              ...(feel.animate === undefined ? {} : { animate: feel.animate }),
            },
          }),
      commands,
    };
  }

  giveBack({ commands }: NativeScrollInput): void {
    this.#sent = [];
    this.#commands = [...commands, ...this.#commands].slice(0, MAX_COMMANDS);
  }

  /**
   * Notes the read a wheel report came in. What the loop did until the read arrived tells whether
   * reports piled up; the time the app takes to handle them says nothing about the wheel.
   */
  #noteRead(at: number): void {
    const last = this.#read;
    if (last?.at === at) {
      last.reports += 1;
      return;
    }
    const idle = loopIdle();
    // Without it nothing tells a blocked loop from a quiet one.
    if (idle === undefined) return;
    this.#read = { at, idle, reports: 1 };
    if (last === undefined) return;
    if (!this.#backlogs.has(last.at))
      this.#notchReports = Math.min(this.#notchReports, last.reports);
    const span = at - last.at;
    const busy = span - (idle - last.idle);
    if (busy >= NOTCH_GAP_MS && busy * 2 >= span) this.#backlogs.set(at, last.at);
  }

  /**
   * Wheel reports that piled up while the event loop was blocked are read at one instant, which
   * would make them one notch. Their times are spread over the interval since the read before, notch
   * by notch; those of the same read that a later frame takes, over the time since the earlier frame.
   */
  #spreadWheel(commands: NativeScrollCommand[]): NativeScrollCommand[] {
    if (this.#backlogs.size === 0) return commands;
    const size = this.#notchReports;
    const times = new Map<NativeScrollCommand, number>();
    const wheel = commands.filter(({ kind }) => kind === "wheel");
    for (const [at, reports] of Map.groupBy(wheel, ({ atMillis }) => atMillis)) {
      const since = this.#backlogs.get(at);
      if (since === undefined) continue;
      const from = Math.max(since, this.#spreadTo);
      const notches = Math.ceil(reports.length / size);
      this.#spreadTo = from < at || notches === 1 ? at : this.#now();
      if (notches === 1) continue;
      const span = this.#spreadTo - from;
      for (const [index, report] of reports.entries())
        times.set(report, from + (span * (Math.floor(index / size) + 1)) / notches);
    }
    // More of the last read can still come.
    for (const at of this.#backlogs.keys()) if (at !== this.#read?.at) this.#backlogs.delete(at);
    if (times.size === 0) return commands;
    return commands.map((command) => ({
      ...command,
      atMillis: times.get(command) ?? command.atMillis,
    }));
  }

  rect(node: bigint): DirectRect | null {
    const placement = this.#placed(String(node));
    if (placement === undefined) return null;
    const { column, row, width, height } = placement.rect;
    return { column, row, width, height };
  }

  /** The part of each element's box that its scroll areas leave visible, for those that have one. */
  shownRects(instances: readonly DirectInstance[]): readonly DirectRect[] {
    return instances.flatMap(({ handle }) => this.#placed(String(handle.node))?.clippedRect ?? []);
  }

  place(node: bigint, point: PointerPoint): PointerPlace | null {
    const placement = this.#placed(String(node));
    if (placement === undefined) return null;
    const { rect, pixelBox } = placement;
    const { column, row, columnFraction, rowFraction } = point;
    if (pixelBox === undefined || columnFraction === undefined || rowFraction === undefined) {
      return { rect, column, row };
    }
    const { cellWidth, cellHeight } = pixelBox;
    const exact = {
      column: rect.column + pixelBox.left / cellWidth,
      row: rect.row + pixelBox.top / cellHeight,
      width: pixelBox.width / cellWidth,
      height: pixelBox.height / cellHeight,
    };
    return { rect: exact, column: column + columnFraction, row: row + rowFraction };
  }

  contentSize(node: bigint): { readonly width: number; readonly height: number } | null {
    const placement = this.#placed(String(node));
    if (placement === undefined) return null;
    return { width: placement.contentRect.width, height: placement.contentRect.height };
  }

  scrollInfo(node: bigint): DirectScrollInfo | null {
    const placement = this.#placed(String(node));
    if (placement === undefined) return null;
    const { rows, columns } = placement.scrollOffset;
    const { width, height } = placement.scrollExtent;
    return { offset: { row: rows, column: columns }, extent: { width, height } };
  }

  contentRect(node: bigint): DirectRect | null {
    const placement = this.#placed(String(node));
    if (placement === undefined) return null;
    const { column, row, width, height } = placement.contentRect;
    return { column, row, width, height };
  }

  /** `at` is when the report arrived; a clock the host supplies counts alone. */
  wheel(node: bigint, delta: number, at?: number, axis?: "x"): void {
    this.#noteRead(this.#wheelTime(at));
    this.#queue(
      { kind: "wheel", node: String(node), amount: delta, ...(axis === undefined ? {} : { axis }) },
      at,
    );
  }

  key(node: bigint, key: string): boolean {
    const command = keyCommand(key);
    if (command === null) return false;
    const heading = command.kind === "home" ? -1 : command.kind === "end" ? 1 : command.amount;
    let { axis } = command;
    if (!this.#canMove(String(node), heading, axis)) {
      // Home and End cross sideways only where nothing on the way scrolls rows.
      const ends = command.kind === "home" || command.kind === "end";
      const rows = this.#canMove(String(node), -1, axis) || this.#canMove(String(node), 1, axis);
      if (!ends || rows || !this.#canMove(String(node), heading, "x")) return false;
      axis = "x";
    }
    this.#queue({
      kind: command.kind,
      node: String(node),
      ...(command.kind === "home" || command.kind === "end" ? {} : { amount: command.amount }),
      ...(axis === undefined ? {} : { axis }),
    });
    return true;
  }

  pageKey(key: string): boolean {
    const modal = this.#graph.topModal()?.handle.node;
    let page: NativeGeometryPlacement | undefined;
    let largest = 0;
    for (const placement of this.#overflowing()) {
      const area = placement.contentRect.width * placement.contentRect.height;
      if (area <= largest) continue;
      if (modal !== undefined && !this.#isWithin(placement.nativeNode, String(modal))) continue;
      page = placement;
      largest = area;
    }
    return page !== undefined && this.key(BigInt(page.nativeNode), key);
  }

  /** Whether `node` is `around` or stands inside it, without a box on the way out to it that `stops`. */
  #isWithin(
    node: string,
    around: string,
    stops?: (box: NativeGeometryPlacement) => boolean,
  ): boolean {
    const seen = new Set<string>();
    for (
      let at = this.#placed(node);
      at !== undefined && !seen.has(at.nativeNode);
      at = at.nativeOwner === null ? undefined : this.#placed(at.nativeOwner)
    ) {
      if (at.nativeNode === around) return true;
      if (stops?.(at) === true) return false;
      seen.add(at.nativeNode);
    }
    return false;
  }

  scrollContainer(node: bigint, offset: number, smooth: boolean, axis?: "x"): boolean {
    const placement = this.#placed(String(node));
    if (placement === undefined || reach(placement, axis) === 0) return false;
    this.#queue({
      kind: "to",
      node: String(node),
      amount: Math.min(Math.max(0, offset), FURTHEST),
      smooth,
      ...(axis === undefined ? {} : { axis }),
    });
    return true;
  }

  reveal(node: bigint, options: DirectScrollIntoViewOptions): readonly RevealMove[] | "unplaced" {
    const target = this.#placed(String(node));
    if (target === undefined) return "unplaced";
    const seen = new Set<string>([target.nativeNode]);
    const moves: RevealMove[] = [];
    // Where the target will stand once the inner containers have moved.
    let { row, column } = target.rect;
    for (
      let port = target.nativeOwner === null ? undefined : this.#placed(target.nativeOwner);
      port !== undefined && !seen.has(port.nativeNode);
      port = port.nativeOwner === null ? undefined : this.#placed(port.nativeOwner)
    ) {
      seen.add(port.nativeNode);
      // The edge of the overlay the target is in: its owner is what opened it, which stays where it is.
      if (port.isOverlay !== target.isOverlay || port.zIndex !== target.zIndex) break;
      const down = revealRows(port, row, target, options);
      const across = revealColumns(port, column, target, options);
      if (down === null && across === null) continue;
      moves.push({
        scroller: BigInt(port.nativeNode),
        ...(down === null ? {} : { row: down }),
        ...(across === null ? {} : { column: across }),
      });
      if (down !== null) row -= down - port.scrollOffset.rows;
      if (across !== null) column -= across - port.scrollOffset.columns;
    }
    return moves;
  }

  /** Whether a container at or above `node`, inside the open modal, has room to move toward `heading`. */
  #canMove(node: string, heading: number, axis: "x" | undefined): boolean {
    const modal = this.#graph.topModal()?.handle.node;
    const seen = new Set<string>();
    for (
      let at = this.#placed(node);
      at !== undefined && !seen.has(at.nativeNode);
      at = at.nativeOwner === null ? undefined : this.#placed(at.nativeOwner)
    ) {
      seen.add(at.nativeNode);
      if (roomIn(at, heading, axis) > 0) return true;
      if (modal !== undefined && at.nativeNode === String(modal)) return false;
    }
    return false;
  }

  /** `within` is the only container the command may move; default any inside the open modal. */
  #queue(
    command: Omit<NativeScrollCommand, "atMillis" | "scope">,
    arrived?: number,
    within = this.#modal(),
  ): void {
    if (this.#commands.length >= MAX_COMMANDS) return;
    this.#commands.push({
      ...command,
      atMillis: command.kind === "wheel" ? this.#wheelTime(arrived) : this.#now(),
      ...(within === undefined ? {} : { scope: within }),
    });
    this.#asked(command);
    this.#requestFrame?.();
  }

  /**
   * Tells the observers of scroll requests. A move to an offset names its container; a gesture names
   * where it starts, and moves a container there or around it: the innermost with room for it.
   */
  #asked(command: Gesture): void {
    this.#onRequest?.((container) => {
      const around = String(container);
      return command.kind === "to"
        ? command.node === around
        : this.#isWithin(command.node, around, (box) => this.#takesAll(box, command));
    });
  }

  /**
   * Whether `box` is sure to have room for a wheel or a line step, with all that is on its way to
   * the terminal ahead of it. After a page or an end key it is not: a glide may be bound for the end.
   */
  #takesAll(box: NativeGeometryPlacement, { kind, axis, amount = 0 }: Gesture): boolean {
    if (kind !== "wheel" && kind !== "line") return false;
    const room = roomIn(box, amount, axis);
    if (room === 0) return false;
    const notch = (this.#feel?.notchRows ?? NOTCH_ROWS) * (axis === "x" ? COLUMNS_PER_ROW : 1);
    const reports = this.#commands.filter((command) => command.kind === "wheel").length;
    let cells = 0;
    let wheeled = Number.NEGATIVE_INFINITY;
    for (const command of [...this.#sent, ...this.#commands]) {
      if (command.axis !== axis) continue;
      const step = command.amount ?? 0;
      if (command.kind === "line") {
        if (step > 0 === amount > 0) cells += Math.abs(step);
      } else if (command.kind === "wheel") {
        // One stream moves a cell a report after its first. More than a notch may yet be spread out.
        const runs = command.atMillis - wheeled < NOTCH_GAP_MS && reports <= this.#notchReports;
        const same = step > 0 === amount > 0;
        wheeled = same ? command.atMillis : Number.NEGATIVE_INFINITY;
        if (same) cells += Math.abs(step) * (runs ? 1 : notch);
      } else if (command.kind !== "to" || command.node === box.nativeNode) return false;
    }
    return cells <= room;
  }

  #modal(): string | undefined {
    const modal = this.#graph.topModal();
    return modal === undefined ? undefined : String(modal.handle.node);
  }

  /** A clock the host supplies counts alone; else the arrival, or one time for all reports read together. */
  #wheelTime(arrived: number | undefined): number {
    return (this.#gestureClock === undefined ? arrived : undefined) ?? this.#readTime();
  }

  #readTime(): number {
    if (this.#readAt === undefined) {
      this.#readAt = this.#now();
      queueMicrotask(() => {
        this.#readAt = undefined;
      });
    }
    return this.#readAt;
  }

  /** The placements with rows to scroll to, in order. */
  #overflowing(): readonly NativeGeometryPlacement[] {
    return [...overflowingPlacements(this.#placements.items).positions()]
      .toSorted((a, b) => a - b)
      .flatMap((at) => this.#placements.at(at) ?? []);
  }

  #placed(node: string): NativeGeometryPlacement | undefined {
    this.#positions ??= this.#byNode(this.#placements.items);
    const position = this.#positions.positionOf(node);
    return position === undefined ? undefined : this.#placements.at(position);
  }
}

/**
 * The nodes of placements present in both commits whose scroll offset changed. One whose record is
 * that of the last commit has another offset only where the frame it opened is another.
 */
function scrolledNodes(before: PlacementList, after: PlacementList): readonly string[] {
  const edit = listEdit(after.items, before.items, true) ?? {
    gone: [...before.items.toArray().keys()],
    fresh: [...after.items.toArray().keys()],
  };
  const fresh = new Set(edit.fresh);
  const ports = portsByFrame(after.items);
  const reframed = framesChanged(before.places.frames, after.places.frames)
    .flatMap((frame) => ports.get(frame) ?? [])
    .filter((position) => !fresh.has(position))
    .toSorted((a, b) => a - b);
  const replaced = new Map(
    edit.gone.map((position) => [before.identityAt(position)?.nativeNode, position] as const),
  );
  const stood = new Map(
    carried(reframed, edit.fresh, edit.gone).map((old, at) => [reframed[at], old] as const),
  );
  return merged(edit.fresh, reframed).flatMap((position) => {
    const node = after.identityAt(position)?.nativeNode;
    const earlier = fresh.has(position) ? replaced.get(node) : stood.get(position);
    const known = earlier === undefined ? undefined : before.at(earlier)?.scrollOffset;
    const offset = known === undefined ? undefined : after.at(position)?.scrollOffset;
    return node === undefined ||
      known === undefined ||
      offset === undefined ||
      (known.rows === offset.rows && known.columns === offset.columns)
      ? []
      : node;
  });
}

/** One axis of a reveal: the element's span on screen inside a container's content box. */
interface Span {
  readonly at: number;
  readonly length: number;
  readonly port: number;
  readonly view: number;
  readonly offset: number;
  readonly max: number;
  readonly margin: readonly [number, number];
  readonly padding: readonly [number, number];
  readonly align: "start" | "center" | "end" | "nearest";
}

/** The offset that shows the span; null when the container need not move. */
function revealOffset(span: Span): number | null {
  const { offset, view, align } = span;
  const [before, after] = span.padding;
  // Cells inside the scrolled content; the rect of a placed element already carries the offset.
  const near = span.at - span.port + offset - span.margin[0];
  const far = near + span.margin[0] + span.length + span.margin[1];
  const start = near - before;
  const end = far - view + after;
  let to: number;
  if (align === "start") to = start;
  else if (align === "end") to = end;
  else if (align === "center") to = Math.floor((near + far - view) / 2);
  else if (far - near > view - before - after) {
    // Larger than the port: untouched while it covers the port, else its start comes into view.
    if (near <= offset + before && far >= offset + view - after) return null;
    to = start;
  } else if (near < offset + before) to = start;
  else if (far > offset + view - after) to = end;
  else return null;
  to = Math.min(Math.max(0, to), span.max);
  return to === offset ? null : to;
}

function revealRows(
  port: NativeGeometryPlacement,
  at: number,
  target: NativeGeometryPlacement,
  options: DirectScrollIntoViewOptions,
): number | null {
  const max = maxRow(port);
  if (max === 0) return null;
  const margin = insets(options.scrollMargin, target.scrollMargin);
  const padding = insets(options.scrollPadding, port.scrollPadding);
  return revealOffset({
    at,
    length: target.rect.height,
    port: port.contentRect.row,
    view: port.contentRect.height,
    offset: port.scrollOffset.rows,
    max,
    margin: [margin.top, margin.bottom],
    padding: [padding.top, padding.bottom],
    align: options.block ?? "start",
  });
}

function revealColumns(
  port: NativeGeometryPlacement,
  at: number,
  target: NativeGeometryPlacement,
  options: DirectScrollIntoViewOptions,
): number | null {
  const max = reach(port, "x");
  if (max === 0) return null;
  const margin = insets(options.scrollMargin, target.scrollMargin);
  const padding = insets(options.scrollPadding, port.scrollPadding);
  return revealOffset({
    at,
    length: target.rect.width,
    port: port.contentRect.column,
    view: port.contentRect.width,
    offset: port.scrollOffset.columns,
    max,
    margin: [margin.left, margin.right],
    padding: [padding.left, padding.right],
    align: options.inline ?? "nearest",
  });
}

/** The cells on each side: the caller's, and the element's own classes on the sides it leaves out. */
function insets(
  value: DirectScrollInsets | undefined,
  own: Exclude<DirectScrollInsets, number> | undefined,
): { top: number; right: number; bottom: number; left: number } {
  const side = (name: "top" | "right" | "bottom" | "left"): number => {
    const given = typeof value === "object" ? value[name] : value;
    return given === undefined ? (own?.[name] ?? 0) : Math.max(0, Math.round(given));
  };
  return { top: side("top"), right: side("right"), bottom: side("bottom"), left: side("left") };
}

/** The furthest a container can be scrolled along `axis`. */
function reach(placement: NativeGeometryPlacement, axis: "x" | undefined): number {
  return axis === "x"
    ? Math.max(0, placement.scrollExtent.width - placement.contentRect.width)
    : maxRow(placement);
}

function maxRow(placement: NativeGeometryPlacement): number {
  return Math.max(0, placement.scrollExtent.height - placement.contentRect.height);
}

/** The cells a container can still be moved toward `heading` by the user. */
function roomIn(box: NativeGeometryPlacement, heading: number, axis: "x" | undefined): number {
  const side = axis === "x" ? "columns" : "rows";
  if (box.scrollLocked?.[side] === true) return 0;
  const offset = box.scrollOffset[side];
  return Math.max(0, heading < 0 ? offset : reach(box, axis) - offset);
}

function scrollArea(placement: NativeGeometryPlacement): TextSelectionScrollArea {
  const { column, row, width, height } = placement.contentRect;
  return {
    node: placement.nativeNode,
    column,
    row,
    width,
    height,
    offset: placement.scrollOffset.rows,
    max: maxRow(placement),
  };
}

export function createDirectScroll(options: DirectScrollOptions): DirectScroll {
  return new Scroll(options);
}
