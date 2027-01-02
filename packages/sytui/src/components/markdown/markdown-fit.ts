import { Component, type ReactNode } from "react";
import { rest, times, isWithin } from "../../react/direct/amounts.ts";
import { isFiber, sharesAround } from "../../react/direct/fiber.ts";
import { ElementLimitError, MOST_SHARES, type Amounts } from "../../react/direct/load.ts";
import type { DirectHandle } from "../../react/direct/public-instance.ts";
import type { Drawn, RoomSharing, Share, Sharer } from "../../react/direct/room-sharing.ts";

/** A new text is whole at once while this many shares stay free; beyond, it waits for what the others need. */
const SHARES_FOR_NEW = 32;
/** How often in a row a text is refused before it is left alone. */
const MAX_REFUSALS = 8;

/** How much of its source one `Markdown` draws: what the sharing of the app gives it. */
export class MarkdownFit implements Sharer {
  readonly #sharing: RoomSharing;
  readonly #redraw: () => void;
  root: DirectHandle | null = null;
  shares = 1;
  drawn: Drawn | null = null;
  isRefused = false;
  /** Counts what it was given, so that the frame draws again. */
  round = 0;
  #given: Share | null = null;
  /** How many times more than thought the text takes: 1 unless a part of it grew by itself. */
  #factor = 1;
  #refusals = 0;
  #cost: Amounts | null = null;

  constructor(sharing: RoomSharing, redraw: () => void) {
    this.#sharing = sharing;
    this.#redraw = redraw;
  }

  mount(): () => void {
    this.#sharing.add(this);
    return () => this.#sharing.delete(this);
  }

  /** What to draw of a text that takes `cost`, when `note` says that it is cut. */
  choose(cost: Amounts, note: Amounts): Share {
    const need = times(cost, this.#factor);
    const given = this.#given;
    if (given === null) {
      if (this.#sharing.fits(need, SHARES_FOR_NEW)) return { kind: "whole", upTo: need };
      return { kind: this.#sharing.fits(note, this.shares + 1) ? "note" : "none" };
    }
    if (given.kind === "none") return given;
    const most = given.kind === "whole" ? given.upTo : given.kind === "part" ? given.most : note;
    if (isWithin(need, most)) return { kind: "whole", upTo: need };
    if (given.kind !== "whole") return given;
    // It grew: that much may be free, or else it stays as it is until the others made room.
    return this.#sharing.fits(rest(need, most), this.shares + 1)
      ? { kind: "whole", upTo: need }
      : { kind: "part", most };
  }

  /** How much of `cost` the blocks of a part may take. */
  within(most: Amounts): Amounts {
    return times(most, 1 / this.#factor);
  }

  /** The last render is on the screen. */
  drew(share: Share, cost: Amounts, held: Amounts, note: Amounts): void {
    const factor = this.#factor;
    this.drawn = { share, need: times(cost, factor), held: times(held, factor), note };
    if (!this.isRefused || this.#cost?.elements !== cost.elements) this.#refusals = 0;
    this.#cost = cost;
    if (share.kind === "whole") this.#given = share;
    else {
      this.#given ??= share;
      this.#sharing.strain();
    }
  }

  give(share: Share): void {
    if (this.#refusals > MAX_REFUSALS) return;
    this.#given = share;
    this.isRefused = false;
    this.round += 1;
    this.#redraw();
  }

  correct(factor: number): void {
    if (factor <= 1 || this.drawn === null) return;
    this.#factor *= factor;
    const { need, held } = this.drawn;
    this.drawn = { ...this.drawn, need: times(need, factor), held: times(held, factor) };
    if (this.#given?.kind === "whole")
      this.#given = { kind: "whole", upTo: times(this.#given.upTo, factor) };
  }

  /** What was drawn had no room after all: other content took it at once, or the text takes more than thought. */
  refuse(): void {
    this.isRefused = true;
    this.#refusals += 1;
    if (this.#refusals > 1) this.correct(2);
    this.#sharing.strain();
  }
}

interface MarkdownFrameProps {
  readonly fit: MarkdownFit;
  readonly round: number;
  readonly children?: ReactNode;
}

interface MarkdownFrameState {
  readonly failure: { readonly error: unknown } | null;
  readonly round: number;
}

/** Around a whole document: one that the app has no room for draws nothing until it is given a share. */
export class MarkdownFrame extends Component<MarkdownFrameProps, MarkdownFrameState> {
  override state: MarkdownFrameState = { failure: null, round: 0 };

  static getDerivedStateFromError(error: unknown): Partial<MarkdownFrameState> {
    return { failure: { error } };
  }

  static getDerivedStateFromProps(
    { round }: MarkdownFrameProps,
    state: MarkdownFrameState,
  ): MarkdownFrameState | null {
    return round === state.round ? null : { failure: null, round };
  }

  override componentDidMount(): void {
    const fiber: unknown = Reflect.get(this, "_reactInternals");
    // Its own share is one more.
    if (isFiber(fiber))
      this.props.fit.shares = Math.min(MOST_SHARES, sharesAround(fiber, MOST_SHARES) + 1);
  }

  override componentDidCatch(error: unknown): void {
    if (error instanceof ElementLimitError) this.props.fit.refuse();
  }

  override render(): ReactNode {
    const { failure } = this.state;
    if (failure === null) return this.props.children;
    // Any other error belongs to the boundary around the document.
    if (!(failure.error instanceof ElementLimitError)) throw failure.error;
    return null;
  }
}
