import { createContext, useContext } from "react";
import { MAX_ELEMENTS, MAX_TEXT_BYTES, MAX_WAITING_BYTES } from "../host-props.ts";
import { each, isSameAmount, isWithin, least, NONE, rest, sum, times } from "./amounts.ts";
import type { DirectInstance } from "./contract.ts";
import { hostElementOf } from "./html.ts";
import { kindOfType } from "./instance.ts";
import { frameBytes, limitOf, Load, waitingBytes, waitingFor, type Amounts } from "./load.ts";
import { textOfChildren } from "./props.ts";
import { instanceOfHandle, type DirectHandle } from "./public-instance.ts";
import type { DirectSink } from "./sink.ts";

/** How much of its text a sharer draws. */
export type Share =
  /** All of it, as long as it takes no more than `upTo` or there is room without asking. */
  | { readonly kind: "whole"; readonly upTo: Amounts }
  /** Its beginning, up to `most`, and the note that says so. */
  | { readonly kind: "part"; readonly most: Amounts }
  | { readonly kind: "note" }
  /** Only its own empty element. */
  | { readonly kind: "none" };

/** What a sharer drew in the last commit, and what it would take. */
export interface Drawn {
  readonly share: Share;
  /** What all of the text takes, at most; a function of the text alone. */
  readonly need: Amounts;
  /** What the text that was drawn takes, at most. */
  readonly held: Amounts;
  readonly note: Amounts;
}

/** A text that shares the room of an app with others. */
export interface Sharer {
  readonly root: DirectHandle | null;
  /** The shares of the limits that the boundaries around it keep free. */
  readonly shares: number;
  readonly drawn: Drawn | null;
  /** It took more than there was, and draws nothing until it is given a share. */
  readonly isRefused: boolean;
  /** A part whose blocks were chosen before it was known what they take. */
  readonly isStale: boolean;
  give(share: Share): void;
  /** Its blocks take `inside` now, which can be more than thought. */
  correct(inside: Amounts): void;
}

/** All texts together take at most this much of what the other content leaves. */
const MOST_OF_FREE = 15 / 16;
/** Of the bytes that wait for the engine, the part that mounted content may hold for good. */
const LASTING = 3 / 4;
/** Nothing is shared out while less than this of each limit is taken. */
const LOW = 3 / 4;
/** The notes of older texts take at most this much of the room from a newer one. */
const MOST_FOR_NOTES = 1 / 4;
/** A part grows and shrinks by this much of the limits, so that a small change moves nothing. */
const STEP = 1 / 64;
/** A frame is filled up to here when a text needs several. */
const FULL_FRAME = 0.9;

const NOTE: Share = Object.freeze({ kind: "note" });
const EMPTY: Share = Object.freeze({ kind: "none" });
const SIZES = { none: 0, note: 1, part: 2, whole: 3 };
const NOTHING = new Load();
/** More than the element of a text takes that has none now. */
const AN_ELEMENT: Amounts = { elements: 1, text: 1_024, context: 8_192, records: 16, sent: 2_048 };

/** A part of everything that content takes as long as it is mounted. */
const ofLimits = (part: number): Amounts => ({
  elements: Math.ceil(MAX_ELEMENTS * part),
  text: Math.ceil(MAX_TEXT_BYTES * part),
  context: Math.ceil(MAX_WAITING_BYTES * part),
  records: 1,
  sent: 1,
});

/** What may be mounted when `shares` stay free. What goes by with a frame is no matter here. */
const lastingLimits = (shares: number): Amounts => ({
  elements: limitOf("elements", shares),
  text: limitOf("text", shares),
  context: limitOf("waiting", shares) * LASTING,
  records: Number.POSITIVE_INFINITY,
  sent: Number.POSITIVE_INFINITY,
});

const isLess = (share: Share, { share: now }: Drawn): boolean =>
  share.kind === now.kind
    ? share.kind === "part" && now.kind === "part" && !isWithin(now.most, share.most)
    : SIZES[share.kind] < SIZES[now.kind];

const isSame = (share: Share, { share: now }: Drawn): boolean =>
  share.kind === now.kind &&
  (share.kind !== "part" || now.kind !== "part" || isSameAmount(share.most, now.most));

/** The blocks that `share` lets a text draw. */
function blocksOf(share: Share, need: Amounts): Amounts {
  if (share.kind === "whole") return need;
  return share.kind === "part" ? least(share.most, need) : NONE;
}

interface Claim extends Drawn {
  readonly text: Sharer;
  /** What its own element takes, which is there always. */
  readonly base: Amounts;
}

/** Whether the blocks of a part grew past what it may take, as code does that a reader opens. */
const isOver = (share: Share, { text, held }: Claim): boolean =>
  share.kind === "part" && text.isStale && !isWithin(held, share.most);

/**
 * Divides the room for elements among the texts of one app. One pass goes from the newest text,
 * the last in the document, to the oldest: each is whole while there is room, the first that is not
 * shows its beginning, and the older ones only a note. That depends on nothing but what the texts
 * need and what the other content takes, never on what the texts show at the moment, so after any
 * change one pass says how it ends. Texts that give way are drawn first, the others after that, in
 * as many frames as it takes to send them.
 */
export class RoomSharing {
  readonly #sink: DirectSink;
  /** Asks for a call of `run` before the next frame. */
  readonly #wake: () => void;
  readonly #texts = new Set<Sharer>();
  #isDue = false;
  /** A text is not whole. */
  #isTight = false;
  /** A part of a text went into the next frame, and more of it comes after that. */
  #isInParts = false;

  constructor(sink: DirectSink, wake: () => void) {
    this.#sink = sink;
    this.#wake = wake;
  }

  get isDue(): boolean {
    return this.#isDue;
  }

  add(text: Sharer): void {
    this.#texts.add(text);
  }

  delete(text: Sharer): void {
    this.#texts.delete(text);
  }

  /** A text could not draw all it has. */
  strain(): void {
    this.#isTight = true;
    this.#ask();
  }

  /** React changed the tree. */
  committed(): void {
    if (this.#texts.size > 0 && (this.#isTight || !this.#isLow())) this.#ask();
  }

  /** The next frame is on its way, and the one after it is empty. */
  sent(): void {
    if (!this.#isInParts) return;
    this.#isInParts = false;
    if (this.#texts.size > 0) this.#ask();
  }

  /** Whether `more` has room in the render under way, when `shares` stay free. */
  fits(more: Amounts, shares: number): boolean {
    return this.#sink.room.fits(more, shares);
  }

  /** Adds to `load` what a new element takes. Returns whether its text is its own. */
  count(load: Load, type: string, props: Readonly<Record<string, unknown>>): boolean {
    const { preflight, onRewrite } = this.#sink;
    const host = hostElementOf(type, props, preflight, onRewrite);
    const kind = kindOfType(host.type);
    const isText = kind === "text";
    const text = isText ? textOfChildren(host.props.children, () => undefined) : null;
    load.add({ kind, props: host.props, text }, "new");
    return isText;
  }

  run(): void {
    if (!this.#isDue) return;
    this.#isDue = false;
    const claims = this.#claims();
    const shares = this.#divide(claims);
    let isGiving = false;
    claims.forEach((claim, index) => {
      const share = shares[index];
      if (
        share === undefined ||
        claim.text.isRefused ||
        !(isLess(share, claim) || isOver(share, claim))
      )
        return;
      isGiving = true;
      claim.text.give(share);
    });
    if (!isGiving) this.#grow(claims, shares);
    this.#isTight = claims.some(({ text, share }) => text.isRefused || share.kind !== "whole");
    if (!this.#isTight && !isGiving && this.#isLow()) this.#sink.weights.clear();
  }

  #ask(): void {
    if (this.#isDue) return;
    this.#isDue = true;
    this.#wake();
  }

  #isLow(): boolean {
    const { elements, text, context } = this.#sink.load;
    return isWithin({ elements, text, context, records: 0, sent: 0 }, LOW_LIMITS);
  }

  /** The texts with what they need, the oldest first. */
  #claims(): Claim[] {
    const claims: Claim[] = [];
    for (const text of this.#inOrder()) {
      const { root, drawn } = text;
      if (drawn === null) continue;
      const instance = root === null ? undefined : instanceOfHandle(root);
      if (instance === undefined || text.isRefused) {
        claims.push({ text, ...drawn, base: AN_ELEMENT });
        continue;
      }
      const base = new Load();
      base.add(instance, "mounted");
      const { note, share } = drawn;
      const isNoted = share.kind === "part" || share.kind === "note";
      text.correct(rest(this.#sink.weights.of(instance), isNoted ? sum(base, note) : base));
      claims.push({ text, ...(text.drawn ?? drawn), base });
    }
    return claims;
  }

  /** By their place in the document; a text that draws nothing has none and counts as the oldest. */
  #inOrder(): Sharer[] {
    const texts = new Map<DirectInstance, Sharer>();
    const above = new Set<DirectInstance>();
    const order: Sharer[] = [];
    for (const text of this.#texts) {
      const instance = text.root === null ? undefined : instanceOfHandle(text.root);
      if (instance === undefined) {
        order.push(text);
        continue;
      }
      texts.set(instance, text);
      for (let at = instance.parent; at !== null && !above.has(at); at = at.parent) above.add(at);
    }
    const visit = (parent: DirectInstance): void => {
      for (const child of parent.children) {
        const text = texts.get(child);
        if (text !== undefined) order.push(text);
        if (above.has(child)) visit(child);
      }
    };
    visit(this.#sink.root);
    return order;
  }

  /** The room for all texts: what the other content leaves, less what stays free for it to grow. */
  #room(claims: readonly Claim[]): Amounts {
    const { load, weights } = this.#sink;
    let others: Amounts = { ...NONE, elements: load.elements, text: load.text };
    others = { ...others, context: load.context };
    for (const { text } of claims) {
      const instance = text.root === null ? undefined : instanceOfHandle(text.root);
      if (instance !== undefined) others = rest(others, weights.of(instance));
    }
    const shares = Math.max(...claims.map(({ text }) => text.shares));
    return least(
      rest(lastingLimits(shares), others),
      times(rest(lastingLimits(0), others), MOST_OF_FREE),
    );
  }

  /** What each text gets, from the last to the first. */
  #divide(claims: readonly Claim[]): Share[] {
    if (claims.length === 0) return [];
    const room = this.#room(claims);
    const mostForNotes = times(room, MOST_FOR_NOTES);
    let free = room;
    let notes = NONE;
    for (const { base, note, need } of claims) {
      free = rest(free, base);
      notes = sum(notes, least(note, need));
    }
    const shares: Share[] = [];
    let isCut = false;
    for (const { note, need } of claims.toReversed()) {
      notes = rest(notes, least(note, need));
      const spare = rest(free, least(notes, mostForNotes));
      if (isWithin(need, free) && (isWithin(need, note) || (!isCut && isWithin(need, spare)))) {
        shares.push({ kind: "whole", upTo: need });
        free = rest(free, need);
        continue;
      }
      const most = each(
        rest(spare, note),
        ofLimits(STEP),
        (a, step) => Math.floor(a / step) * step,
      );
      const isPart = !isCut && most.elements > 0 && most.text > 0 && most.context > 0;
      isCut = true;
      if (isPart) {
        shares.push({ kind: "part", most });
        free = rest(free, sum(most, note));
        // What is left over is less than a step: it is kept for the notes.
        free = { ...free, records: room.records, sent: room.sent };
      } else if (isWithin(note, free)) {
        shares.push(NOTE);
        free = rest(free, note);
      } else shares.push(EMPTY);
    }
    return shares.toReversed();
  }

  /** Gives the texts that may show more as much as the next frame carries, the newest first. */
  #grow(claims: readonly Claim[], shares: readonly Share[]): void {
    const growing = claims.flatMap((claim, index) => {
      const goal = shares[index];
      if (goal === undefined) return [];
      const isDone = claim.text.isRefused
        ? goal.kind === "none"
        : isSame(goal, claim) && !claim.text.isStale;
      return isDone ? [] : [{ ...claim, goal }];
    });
    if (growing.length === 0) return;
    const { load, room } = this.#sink;
    room.compact();
    const kept = Math.max(...claims.map(({ text }) => text.shares));
    let frame = limitOf("frame", kept) - frameBytes(load, NOTHING);
    let waiting = limitOf("waiting", kept) - waitingBytes(load, NOTHING);
    for (const { text, need, held, base, note, goal } of growing.toReversed()) {
      const before = text.isRefused ? NONE : held;
      const blocks = rest(blocksOf(goal, need), before);
      const more = sum(blocks, text.isRefused ? sum(base, note) : note);
      const part = Math.min(1, frame / more.sent, waiting / waitingFor(more));
      if (part === 1) {
        text.give(goal);
        frame -= more.sent;
        waiting -= waitingFor(more);
        continue;
      }
      if (!this.#isInParts && part > 0 && goal.kind !== "note")
        text.give({ kind: "part", most: sum(before, times(blocks, part * FULL_FRAME)) });
      this.#isInParts = true;
      return;
    }
  }
}

const LOW_LIMITS = times(lastingLimits(0), LOW);

/** The sharing of the app that a component is in. */
export const RoomSharingContext = createContext<RoomSharing | null>(null);

export function useRoomSharing(): RoomSharing {
  const sharing = useContext(RoomSharingContext);
  if (sharing === null) throw new TypeError("a component requires a SyTUI React root");
  return sharing;
}
