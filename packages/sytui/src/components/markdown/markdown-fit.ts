import { MAX_ELEMENTS } from "../../react/host-props.ts";
import { instanceOfHandle, type DirectHandle } from "../../react/direct/public-instance.ts";
import { shareOfLimits } from "../../react/direct/element-room.ts";
import { weighInside } from "../../react/direct/fiber.ts";
import { isOfFrame, Load, type Refusal } from "../../react/direct/load.ts";

/** Of the part that React built before there was no room, this much is tried. */
const TRIED = 0.95;
/** With this much free, a cut text tries again even if its rest needs more. */
const ENOUGH = shareOfLimits(1 / 16);
/** What a text needs of which nothing was built. */
const SOME = shareOfLimits(1 / 64);
/** A text with fewer elements takes room from the texts before it. */
const SMALL = MAX_ELEMENTS / 8;
/** A text with more characters gives half of what it shows. */
const LONG = 4_096;

/** Where to cut `text` before `limit`: after a line, else after a word, else at `start`. */
function cutBefore(text: string, start: number, limit: number): number {
  for (const gap of ["\n", " "]) {
    const at = text.lastIndexOf(gap, limit - 1) + 1;
    if (at > start) return at;
  }
  return start;
}

const beginsWith = (text: string, head: string): boolean =>
  // `===` on slices compares in bulk; `startsWith` goes character by character.
  text.length >= head.length && text.slice(0, head.length) === head;

function loadOf(root: DirectHandle | null): Load {
  const load = new Load();
  const instance = root === null ? undefined : instanceOfHandle(root);
  if (instance !== undefined) weighInside(instance, load);
  return load;
}

/** What the part that was refused still needs, as far as one can tell from what was built. */
function needOf({ part, inside }: Refusal): Load {
  if (part === 0 || inside.elements === 0) return SOME;
  const rest = 1 / part - TRIED;
  const need = new Load();
  const most = Math.min(
    rest,
    ENOUGH.elements / inside.elements,
    ENOUGH.text / Math.max(inside.text, 1),
    ENOUGH.context / Math.max(inside.context, 1),
    ENOUGH.sent / Math.max(inside.sent, 1),
  );
  need.merge(inside, most);
  return need;
}

interface Wait {
  readonly refusal: Refusal;
  readonly need: Load;
  /** Whether older texts may have to make room. */
  readonly claims: boolean;
}

/** The `Markdown`s of one app in the order they were mounted: the last ones matter most. */
export class MarkdownShelf {
  readonly #texts = new Set<MarkdownFit>();
  readonly #claims = new Map<MarkdownFit, Refusal>();

  add(text: MarkdownFit): void {
    this.#texts.add(text);
  }

  delete(text: MarkdownFit): void {
    this.#texts.delete(text);
    this.#claims.delete(text);
  }

  /** `text` shows little and has no room: one that is older makes some. */
  claim(text: MarkdownFit, refusal: Refusal): void {
    if (this.#claims.size === 0) queueMicrotask(() => this.#settle());
    this.#claims.set(text, refusal);
  }

  #settle(): void {
    for (const { room } of this.#claims.values()) room.offer();
    const texts = [...this.#texts];
    let giver = 0;
    for (let last = texts.length - 1; last > giver; last -= 1) {
      const claimant = texts[last];
      const refusal = claimant === undefined ? undefined : this.#claims.get(claimant);
      if (claimant === undefined || refusal === undefined || !claimant.isWaiting) continue;
      while (giver < last && texts[giver]?.showsNothing === true) giver += 1;
      if (giver === last) break;
      texts[giver]?.give(refusal);
      giver += 1;
      claimant.retry();
    }
    this.#claims.clear();
  }
}

const shelves = new WeakMap<object, MarkdownShelf>();

/** The shelf of the app that `app` stands for. */
export function shelfOf(app: object): MarkdownShelf {
  let shelf = shelves.get(app);
  if (shelf === undefined) shelves.set(app, (shelf = new MarkdownShelf()));
  return shelf;
}

/** How much of a source one `Markdown` draws: all of it while the app has room for the elements. */
export class MarkdownFit {
  readonly #shelf: MarkdownShelf;
  readonly #onChange: () => void;
  /** The document's element. */
  root: DirectHandle | null = null;
  /** A run was refused in the render under way, so the runs after it draw nothing. */
  full = false;
  /** The text of the last render, and the last one that was drawn to its end. */
  #shown = "";
  #drawn = "";
  #cut: string | null = null;
  /** From this length on a source that begins with `#cut` is known to be too long. */
  #refused = 0;
  #isCut = false;
  /** What to wait for once the cut text is on the screen. */
  #next: Wait | null = null;
  #stop: (() => void) | null = null;
  /** Whether the text was cut again after it had tried, and how much it showed before. */
  #hasTried = false;
  #before = 0;

  constructor(shelf: MarkdownShelf, onChange: () => void) {
    this.#shelf = shelf;
    this.#onChange = onChange;
  }

  get isWaiting(): boolean {
    return this.#stop !== null;
  }

  get showsNothing(): boolean {
    return this.#shown === "";
  }

  mount(): () => void {
    this.#shelf.add(this);
    return () => {
      this.#shelf.delete(this);
      this.#rest();
    };
  }

  /** The beginning of `source` to draw. */
  take(source: string): string {
    this.full = false;
    const cut = this.#cut;
    this.#isCut = cut !== null && source.length >= this.#refused && beginsWith(source, cut);
    this.#shown = this.#isCut && cut !== null ? cut : source;
    return this.#shown;
  }

  /** The last render is on the screen. */
  drew(): void {
    if (this.full) return;
    this.#drawn = this.#shown;
    if (!this.#isCut) {
      this.#cut = null;
      this.#next = null;
      this.#hasTried = false;
      this.#rest();
    } else if (this.#next !== null) {
      const next = this.#next;
      this.#next = null;
      this.#wait(next);
    }
  }

  /** The blocks between two offsets did not fit: keeps what was drawn before, else tries the part that did. */
  refuse(start: number, end: number, refusal: Refusal | null): void {
    const shown = this.#shown;
    const drawn = this.#drawn.length;
    const part = refusal?.part ?? 0;
    const at =
      drawn > 0 && drawn < shown.length && beginsWith(shown, this.#drawn)
        ? Math.max(drawn, start)
        : cutBefore(shown, start, start + Math.floor((end - start) * part * TRIED));
    this.#cutAt(
      at,
      end,
      refusal === null ? null : { refusal, need: needOf(refusal), claims: true },
    );
  }

  /** Makes room for a newer text, and waits until there is as much again. */
  give(refusal: Refusal): void {
    const shown = this.#shown;
    const at = shown.length > LONG ? cutBefore(shown, 0, shown.length / 2) : 0;
    const need = new Load();
    need.merge(loadOf(this.root), 1 - at / Math.max(shown.length, 1));
    need.merge(SOME, 1);
    const refused = Math.max(at, this.#isCut ? this.#refused : shown.length);
    this.#hasTried = false;
    this.#cutAt(at, refused, { refusal, need, claims: false });
  }

  /** Draws the whole source again, as far as it goes. */
  retry(): void {
    this.#rest();
    this.#before = this.#cut?.length ?? 0;
    this.#hasTried = true;
    this.#cut = null;
    this.#drawn = "";
    this.#onChange();
  }

  #cutAt(at: number, refused: number, next: Wait | null): void {
    this.#rest();
    this.#refused = refused;
    this.#cut = this.#shown.slice(0, at);
    this.#next = next;
    this.#onChange();
  }

  #wait({ refusal, need, claims }: Wait): void {
    const { measure, shares, room } = refusal;
    this.#rest();
    // A long text may come in several frames, as long as each brings more of it.
    const isAfterFrame =
      isOfFrame(measure) && (!this.#hasTried || this.#shown.length > this.#before);
    if (measure === "frame" && !isAfterFrame) return;
    this.#stop = room.whenFree({
      measure,
      shares,
      room: need,
      tried: this.#hasTried && !isAfterFrame ? room.lasting(measure) : null,
      isAfterFrame,
      retry: () => this.retry(),
    });
    if (claims && !isAfterFrame && loadOf(this.root).elements < SMALL)
      this.#shelf.claim(this, refusal);
  }

  #rest(): void {
    this.#stop?.();
    this.#stop = null;
  }
}
