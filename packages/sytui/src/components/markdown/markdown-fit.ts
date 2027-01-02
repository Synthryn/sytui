import { Component, type ReactNode } from "react";
import {
  each,
  isSameAmount,
  isWithin,
  NONE,
  rest,
  sum,
  times,
} from "../../react/direct/amounts.ts";
import { isFiber, sharesAround } from "../../react/direct/fiber.ts";
import { ElementLimitError, MOST_SHARES, type Amounts } from "../../react/direct/load.ts";
import type { DirectHandle } from "../../react/direct/public-instance.ts";
import type { Drawn, RoomSharing, Share, Sharer } from "../../react/direct/room-sharing.ts";

/** A new text is whole at once while this many shares stay free; beyond, it waits for what the others need. */
const SHARES_FOR_NEW = 32;
/** How often a text that stays the same is tried again with less, or with more, before it is left alone. */
const MAX_RETRIES = 8;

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
  /** Another one mounts the blocks anew, without what a reader opened in them. */
  edition = 0;
  #given: Share | null = null;
  /** The last render, by the estimate alone. */
  #last: Drawn | null = null;
  /** What is mounted beyond the estimate, such as the lines of code that a reader opened. */
  #extra = NONE;
  /** The same when the blocks were chosen. */
  #chosenExtra = NONE;
  /** How often `#extra` fell while the text stayed the same. */
  #falls = 0;
  #refusals = 0;
  /** More than 1 once a text that stays the same was refused again. */
  #margin = 1;

  constructor(sharing: RoomSharing, redraw: () => void) {
    this.#sharing = sharing;
    this.#redraw = redraw;
  }

  mount(): () => void {
    this.#sharing.add(this);
    return () => this.#sharing.delete(this);
  }

  get isStale(): boolean {
    return this.#last?.share.kind === "part" && !isSameAmount(this.#extra, this.#chosenExtra);
  }

  /** What to draw of a text that takes `cost`, when `note` says that it is cut. */
  choose(cost: Amounts, note: Amounts): Share {
    const need = this.#corrected(cost);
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
    return rest(times(most, 1 / this.#margin), this.#extra);
  }

  /** The last render is on the screen. */
  drew(share: Share, cost: Amounts, held: Amounts, note: Amounts): void {
    const isOther = this.#last === null || !isSameAmount(this.#last.need, cost);
    if (isOther) this.#falls = 0;
    if (isOther || !this.isRefused) this.#refusals = 0;
    if (isOther || (share.kind === "whole" && !this.isRefused)) this.#margin = 1;
    this.#last = { share, need: cost, held, note };
    this.#chosenExtra = this.#extra;
    if (share.kind === "whole") this.#given = share;
    this.#describe();
    if (share.kind !== "whole") {
      this.#given ??= share;
      this.#sharing.strain();
    }
  }

  give(share: Share): void {
    if (this.#refusals > MAX_RETRIES) return;
    this.#given = share;
    this.isRefused = false;
    this.round += 1;
    this.#redraw();
  }

  correct(inside: Amounts): void {
    if (this.#last === null) return;
    const more = each(inside, this.#last.held, (now, thought) =>
      Math.max(0, Math.round(now - thought)),
    );
    const extra = { ...more, records: 0, sent: 0 };
    if (isSameAmount(extra, this.#extra)) return;
    if (!isWithin(this.#extra, extra)) {
      if (this.#falls >= MAX_RETRIES) return;
      this.#falls += 1;
      // The cut went through what was opened. Shown again, it would take the same room again.
      if (this.#last.share.kind === "part") {
        this.edition += 1;
        this.#extra = NONE;
        this.#describe();
        return;
      }
    }
    this.#extra = extra;
    this.#describe();
  }

  #corrected(amounts: Amounts): Amounts {
    return times(sum(amounts, this.#extra), this.#margin);
  }

  /** Says what was drawn, with all that is known by now. */
  #describe(): void {
    if (this.#last === null) return;
    const { share, need, held, note } = this.#last;
    const all = this.#corrected(need);
    const now: Share = share.kind === "whole" ? { kind: "whole", upTo: all } : share;
    this.drawn = { share: now, need: all, held: this.#corrected(held), note };
    if (now.kind === "whole" && this.#given?.kind === "whole") this.#given = now;
  }

  /** What was drawn had no room after all: other content took it at once, or the text takes more than thought. */
  refuse(): void {
    this.isRefused = true;
    this.#refusals += 1;
    // Nothing of it is mounted any more.
    this.#extra = NONE;
    if (this.#refusals > 1) this.#margin *= 2;
    this.#describe();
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
