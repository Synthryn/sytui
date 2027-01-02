import {
  changeBox,
  everyBox,
  PLAIN,
  scrollsColumns,
  scrollsRows,
  type Box,
  type Flow,
  type Inset,
  type Place,
  type Scroll,
} from "./box.ts";
import { createRandom, type Random } from "./random.ts";

const ROW = 16;
const COLUMN = 8;
/** Pages from this seed on also centre what they hold. */
const CENTRED = 100_000;
/** More boxes than this are not added. */
const MOST_BOXES = 60;
const WORDS = [
  "alpha",
  "漢字かな",
  "beta gamma",
  "🙂 wide",
  "é",
  "a longer piece of text",
  "日本",
  "x",
];

/** What a terminal sends for the keys that scroll. */
export const KEYS = {
  down: "\u001b[B",
  up: "\u001b[A",
  pageDown: "\u001b[6~",
  pageUp: "\u001b[5~",
  end: "\u001b[F",
  home: "\u001b[H",
} as const;

export type Step =
  | { readonly do: "page" }
  | { readonly do: "scroll"; readonly id: number; readonly row?: number; readonly column?: number }
  | { readonly do: "scrollBy"; readonly id: number; readonly row: number; readonly column: number }
  | { readonly do: "reveal"; readonly id: number; readonly block: "start" | "center" | "nearest" }
  | { readonly do: "wheel"; readonly column: number; readonly row: number; readonly rows: number }
  | { readonly do: "focus"; readonly id: number }
  | { readonly do: "key"; readonly key: keyof typeof KEYS }
  | { readonly do: "drag"; readonly from: readonly number[]; readonly to: readonly number[] }
  | { readonly do: "resize"; readonly columns: number; readonly rows: number };

/** A page that a seed makes and changes. */
export interface RandomPage {
  readonly root: () => Box;
  readonly size: () => { readonly columns: number; readonly rows: number };
  /** What happens next: everything in one list comes before the next frame is drawn. */
  readonly next: () => readonly Step[];
}

/** A length in pixels: mostly whole cells, now and then half of one. */
function length(random: Random, unit: number, from: number, to: number): number {
  const half = random.chance(15) ? unit / 2 : 0;
  return random.within(from, to) * unit + half;
}

function textOf(random: Random): string {
  const words = Array.from({ length: random.within(1, 7) }, () => random.pick(WORDS) ?? "");
  return words.join(" ");
}

function insetOf(random: Random, place: Place): Inset {
  if (place === "static") return {};
  const side = (name: keyof Inset, unit: number, percent: number): Inset =>
    random.chance(percent) ? { [name]: length(random, unit, -1, 3) } : {};
  return {
    ...side("top", ROW, 65),
    ...side("left", COLUMN, 45),
    ...side("bottom", ROW, 20),
    ...side("right", COLUMN, 15),
  };
}

const PLACES: readonly Place[] = [
  ...Array<Place>(13).fill("static"),
  ...Array<Place>(3).fill("relative"),
  ...Array<Place>(2).fill("sticky"),
  "absolute",
  "fixed",
];
const SCROLLS: readonly Scroll[] = [
  "rows",
  "rows",
  "rows",
  "both",
  "both",
  "columns",
  "hidden",
  "clip",
];
const FLOWS: readonly Flow[] = [
  ...Array<Flow>(8).fill("column"),
  ...Array<Flow>(4).fill("row"),
  "block",
  "block",
  "column-reverse",
  "row-reverse",
];

class Page {
  readonly #random: Random;
  readonly #centres: boolean;
  #last = 1;
  root: Box;
  size: { columns: number; rows: number };

  constructor(seed: number) {
    this.#random = createRandom(seed);
    this.#centres = seed >= CENTRED;
    const random = this.#random;
    this.size = { columns: random.within(14, 34), rows: random.within(6, 14) };
    this.root = {
      ...PLAIN,
      id: 1,
      width: undefined,
      height: undefined,
      scroll: random.pick(["none", "none", "rows", "both"] as const) ?? "none",
      children: Array.from({ length: random.within(2, 4) }, () => this.#box(1)),
    };
    const list = this.#list();
    const tracks = random.chance(40) ? [this.#track(list)] : [];
    this.root = { ...this.root, children: [list, ...this.root.children, ...tracks] };
  }

  #leaf(): Box {
    const random = this.#random;
    this.#last += 1;
    if (random.chance(6)) {
      const text = random.pick(WORDS) ?? "";
      return { ...PLAIN, id: this.#last, kind: "field", width: 12 * COLUMN, text };
    }
    const place = random.chance(12) ? (random.pick(PLACES) ?? "static") : "static";
    return {
      ...PLAIN,
      id: this.#last,
      kind: random.chance(25) ? "line" : "text",
      flow: "block",
      place,
      inset: insetOf(random, place),
      height: random.chance(8) ? length(random, ROW, 1, 2) : undefined,
      color: random.chance(40) ? random.within(1, 4) : 0,
      text: textOf(random),
    };
  }

  #box(depth: number): Box {
    const random = this.#random;
    if (depth > 4 || random.chance(25 + depth * 8)) return this.#leaf();
    this.#last += 1;
    const id = this.#last;
    const place = random.pick(PLACES) ?? "static";
    const scroll = random.chance(40) ? (random.pick(SCROLLS) ?? "none") : "none";
    const bounded = scroll !== "none" || random.chance(20);
    return {
      ...PLAIN,
      id,
      place,
      inset: insetOf(random, place),
      scroll,
      flow: random.pick(FLOWS) ?? "column",
      height: bounded ? length(random, ROW, 2, 8) : undefined,
      width: random.chance(bounded ? 60 : 15) ? length(random, COLUMN, 5, 26) : undefined,
      padding: random.chance(15) ? COLUMN : 0,
      frame: random.pick(["none", "none", "none", "none", "border", "round"] as const) ?? "none",
      shift: random.chance(6)
        ? [random.within(-2, 2) * COLUMN, random.within(-1, 1) * ROW]
        : [0, 0],
      follows: random.chance(25),
      centres: this.#centres && random.chance(50),
      // A screen has room for a few backgrounds over one another.
      color: random.chance(25) ? random.within(1, 4) : 0,
      children: Array.from({ length: random.within(1, 5) }, () => this.#box(depth + 1)),
    };
  }

  /** A scroll box with more rows in it than it can show. */
  #list(): Box {
    const random = this.#random;
    this.#last += 1;
    const id = this.#last;
    const children = Array.from({ length: random.within(5, 12) }, () => this.#box(3));
    const height = length(random, ROW, 3, 8);
    return { ...PLAIN, id, scroll: "rows", height, follows: random.chance(30), children };
  }

  /** A track at the right edge whose thumb shows how far `list` is scrolled. */
  #track(list: Box): Box {
    this.#last += 2;
    const thumb: Box = {
      ...PLAIN,
      id: this.#last,
      kind: "thumb",
      anchor: list.id,
      color: 1,
      width: COLUMN,
    };
    const inset = { top: 0, right: 0 };
    const size = { width: COLUMN, height: list.height };
    const track: Box = { ...PLAIN, id: this.#last - 1, place: "absolute", inset, ...size };
    return { ...track, children: [thumb] };
  }

  #any(wanted: (box: Box) => boolean): Box | undefined {
    const found = everyBox(this.root).filter(wanted);
    return found.length === 0 ? undefined : this.#random.pick(found);
  }

  #change(id: number, change: Partial<Box>): void {
    this.root = changeBox(this.root, id, (box) => ({ ...box, ...change }));
  }

  #insert(parent: Box, child: Box): void {
    const at = this.#random.within(0, parent.children.length);
    this.#change(parent.id, { children: parent.children.toSpliced(at, 0, child) });
  }

  /** Menus and thumbs go with the box they belong to. */
  #dropLost(): void {
    for (;;) {
      const boxes = everyBox(this.root);
      const here = new Set(boxes.map(({ id }) => id));
      const lost = boxes.find(({ anchor }) => anchor !== undefined && !here.has(anchor));
      if (lost === undefined) return;
      this.root = changeBox(this.root, lost.id, () => null);
    }
  }

  /** The boxes of all menus. A menu is beside none of them, or two could be beside one another. */
  #inMenus(): ReadonlySet<number> {
    const menus = everyBox(this.root).filter(({ kind }) => kind === "menu");
    return new Set(menus.flatMap(everyBox).map(({ id }) => id));
  }

  #openMenu(): void {
    const random = this.#random;
    const around = this.#any(({ kind }) => kind === "box");
    const inMenus = this.#inMenus();
    const anchor = this.#any(({ id }) => id !== 1 && !inMenus.has(id));
    if (around === undefined || anchor === undefined) return;
    this.#last += 1;
    const menu: Box = {
      ...PLAIN,
      id: this.#last,
      kind: "menu",
      anchor: anchor.id,
      side: random.pick(["bottom", "top", "left", "right start", "bottom end"]) ?? "bottom",
      scroll: random.chance(30) ? "rows" : "none",
      height: random.chance(50) ? length(random, ROW, 2, 5) : undefined,
      width: length(random, COLUMN, 5, 14),
      color: random.within(1, 4),
      children: Array.from({ length: random.within(1, 4) }, () => this.#box(3)),
    };
    this.#change(around.id, { children: [...around.children, menu] });
  }

  #move(): void {
    const moved = this.#any(({ id, kind }) => id !== 1 && kind !== "menu");
    if (moved === undefined) return;
    const closed = new Set([...everyBox(moved).map(({ id }) => id), ...this.#inMenus()]);
    const target = this.#any(({ id, kind }) => kind === "box" && !closed.has(id));
    if (target === undefined) return;
    this.root = changeBox(this.root, moved.id, () => null);
    const parent = everyBox(this.root).find(({ id }) => id === target.id);
    if (parent !== undefined) this.#insert(parent, moved);
  }

  #grow(): void {
    const room = everyBox(this.root).length < MOST_BOXES;
    const box = this.#any(({ kind }) => kind === "box");
    if (box === undefined || !room) return;
    const child = this.#box(3);
    // Content often comes at the end, while the end is followed.
    if (this.#random.chance(50)) this.#change(box.id, { children: [...box.children, child] });
    else this.#insert(box, child);
  }

  #remove(wanted: (box: Box) => boolean): void {
    const box = this.#any(wanted);
    if (box !== undefined) this.root = changeBox(this.root, box.id, () => null);
  }

  #changePage(): void {
    const random = this.#random;
    const roll = random.within(1, 100);
    if (roll <= 24) {
      const text = this.#any(({ kind }) => kind === "text" || kind === "line");
      if (text !== undefined) this.#change(text.id, { text: textOf(random) });
    } else if (roll <= 48) this.#grow();
    else if (roll <= 60) this.#remove(({ id, kind }) => id !== 1 && kind !== "menu");
    else if (roll <= 68) this.#move();
    else if (roll <= 76) {
      const box = this.#any(({ id, kind }) => id !== 1 && kind === "box");
      if (box !== undefined) {
        const scroll = box.scroll === "none" ? (random.pick(SCROLLS) ?? "rows") : "none";
        const height = box.height ?? length(random, ROW, 2, 8);
        this.#change(box.id, scroll === "none" ? { scroll } : { scroll, height });
      }
    } else if (roll <= 82) {
      const box = this.#any(({ id, kind }) => id !== 1 && kind !== "menu");
      const place = random.pick(PLACES) ?? "static";
      if (box !== undefined) this.#change(box.id, { place, inset: insetOf(random, place) });
    } else if (roll <= 88) {
      const box = this.#any(({ height }) => height !== undefined);
      if (box !== undefined) this.#change(box.id, { height: length(random, ROW, 1, 9) });
    } else if (roll <= 91) {
      const box = this.#any(({ id, kind }) => id !== 1 && kind !== "menu");
      if (box !== undefined) this.#change(box.id, { isHidden: !box.isHidden });
    } else if (roll <= 96) this.#openMenu();
    else this.#remove(({ kind }) => kind === "menu");
    this.#dropLost();
  }

  #cell(): readonly [number, number] {
    const { columns, rows } = this.size;
    return [this.#random.within(0, columns - 1), this.#random.within(0, rows - 1)];
  }

  #scroll(): Step {
    const random = this.#random;
    const roll = random.within(1, 10);
    const [column, row] = this.#cell();
    const box = this.#any((found) => scrollsRows(found) || scrollsColumns(found));
    if (roll <= 3 || box === undefined) {
      return { do: "wheel", column, row, rows: random.pick([-3, -1, 1, 1, 2, 4]) ?? 1 };
    }
    if (roll === 4) {
      const target = this.#any(({ id }) => id !== 1);
      const block = random.pick(["start", "center", "nearest"] as const) ?? "start";
      if (target !== undefined) return { do: "reveal", id: target.id, block };
    }
    if (roll <= 7) {
      return {
        do: "scrollBy",
        id: box.id,
        row: random.within(-3, 4),
        column: random.within(-2, 3),
      };
    }
    // Now and then far past the end.
    const far = random.chance(15) ? 500 : 20;
    return {
      do: "scroll",
      id: box.id,
      ...(scrollsRows(box) ? { row: random.within(0, far) } : {}),
      ...(scrollsColumns(box) ? { column: random.within(0, far) } : {}),
    };
  }

  #one(): Step {
    const roll = this.#random.within(1, 100);
    if (roll <= 44) return this.#scroll();
    if (roll <= 48) {
      const box = this.#any((found) => found.kind === "field" || scrollsRows(found));
      if (box !== undefined) return { do: "focus", id: box.id };
    }
    if (roll <= 54) {
      const keys = ["down", "up", "pageDown", "pageUp", "end", "home"] as const;
      return { do: "key", key: this.#random.pick(keys) ?? "down" };
    }
    if (roll <= 60) return { do: "drag", from: this.#cell(), to: this.#cell() };
    if (roll <= 64) {
      this.size = { columns: this.#random.within(12, 36), rows: this.#random.within(5, 15) };
      return { do: "resize", ...this.size };
    }
    this.#changePage();
    return { do: "page" };
  }

  next(): readonly Step[] {
    const many = this.#random.chance(40) ? this.#random.within(2, 4) : 1;
    return Array.from({ length: many }, () => this.#one());
  }
}

export function createPage(seed: number): RandomPage {
  const page = new Page(seed);
  return { root: () => page.root, size: () => page.size, next: () => page.next() };
}
