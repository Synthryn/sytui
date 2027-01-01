import type { SytuiApp } from "../facade-types.ts";
import type { NativeAppliedCommit } from "../host/index.ts";
import { at } from "../runtime/indexed.ts";
import { unreachable } from "../runtime/unreachable.ts";
import { elementRecord } from "./elements.ts";
import { readPage, type Page, type PageElement } from "./elements-tree.ts";
import { queryElements } from "./query.ts";
import type { ConsoleAppView } from "./port.ts";
import type { ConsoleBox, ElementRecord } from "./schema.ts";
import type { PageSource } from "./sources.ts";
import { PageStyles } from "./styles.ts";
import { styleReader } from "./svg-style.ts";

/** What the overlay shows. */
export interface Inspected {
  /** The same record the commands answer with, its styles included. */
  readonly record: ElementRecord;
  /** What cuts the element, where an element does. */
  readonly cutter: ElementRecord | null;
  /** The app's own colours behind it, each once. */
  readonly grounds: readonly string[];
  readonly columns: number;
  readonly rows: number;
  /** Lines of the record scrolled past. */
  readonly scrolled: number;
  /** The app is drawn as pictures. */
  readonly graphics: boolean;
  /** The terminal draws ASCII only. */
  readonly ascii: boolean;
}

export type Step = "parent" | "child" | "before" | "after" | "next" | "previous";

/** Which element the overlay points at. It reads the app's page and changes nothing of it. */
export class OverlayStore {
  readonly #listeners = new Set<() => void>();
  readonly #surface: PageSource["surface"];
  #view: ConsoleAppView | null = null;
  #app: SytuiApp<null> | null = null;
  #commit: NativeAppliedCommit | null = null;
  #shown: Inspected | null = null;
  /** The element pointed at and those around it, for when it leaves the page. */
  #path: readonly string[] = [];
  #refreshing = false;

  constructor(surface: PageSource["surface"]) {
    this.#surface = surface;
  }

  /** Null while the overlay is closed. */
  readonly snapshot = (): Inspected | null => this.#shown;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  attach(view: ConsoleAppView): void {
    this.#view = view;
  }

  started(app: SytuiApp<null>): void {
    this.#app = app;
  }

  /** A frame of the app; what it changed about the element shows in a frame of the overlay's own. */
  committed(commit: NativeAppliedCommit, failed: () => void): void {
    this.#commit = commit;
    if (this.#shown === null || this.#refreshing) return;
    this.#refreshing = true;
    queueMicrotask(() => {
      this.#refreshing = false;
      if (this.#shown === null) return;
      try {
        this.#show(this.#page(), this.#path, this.#shown.scrolled);
      } catch {
        failed();
      }
    });
  }

  /** Points at what has the focus; does nothing before the app drew. */
  open(): void {
    const page = this.#page();
    const { focused } = page ?? {};
    this.#show(page, focused === null || focused === undefined ? [] : [focused], 0);
  }

  close(): void {
    this.#path = [];
    this.#publish(null);
  }

  step(to: Step): void {
    const page = this.#page();
    const element = page?.byId.get(this.#path[0] ?? "");
    if (page === null || element === undefined) return;
    const next = stepFrom(page, element, to);
    if (next !== undefined && next !== element) this.#show(page, [next.id], 0);
  }

  /** Points at what is drawn last over a cell. */
  point(column: number, row: number): void {
    const page = this.#page();
    if (page === null) return;
    const [found] = queryElements(page, {
      kind: "elements",
      id: null,
      testId: null,
      role: null,
      name: null,
      text: null,
      at: { column, row },
      styles: false,
      limit: 1,
    });
    if (found !== undefined && found.id !== this.#path[0]) this.#show(page, [found.id], 0);
  }

  /** `most` is the last line the record can be scrolled to. */
  scroll(lines: number, most: number): void {
    if (this.#shown === null) return;
    const scrolled = Math.min(most, Math.max(0, this.#shown.scrolled + lines));
    if (scrolled !== this.#shown.scrolled) this.#publish({ ...this.#shown, scrolled });
  }

  #page(): Page | null {
    return this.#view === null || this.#commit === null
      ? null
      : readPage(this.#view, this.#commit, this.#app?.styleEnvironment ?? null);
  }

  /** Shows the first of `path` that is on the page, else the page's first element. */
  #show(page: Page | null, path: readonly string[], scrolled: number): void {
    if (page === null) return;
    const element =
      path.map((id) => page.byId.get(id)).find((one) => one !== undefined) ?? page.elements[0];
    // An app that shows nothing for a moment keeps what was shown last.
    if (element === undefined) return;
    this.#path = pathOf(element);
    const styles = new PageStyles(page);
    const record = elementRecord(page, styles, element, true);
    const cutter = page.byId.get(record.clippedBy ?? "");
    const next: Inspected = {
      record,
      cutter: cutter === undefined ? null : elementRecord(page, styles, cutter, false),
      grounds: groundsIn(page, record.shown),
      columns: page.commit.columns,
      rows: page.commit.rows,
      scrolled,
      graphics: this.#surface().route !== "cell",
      ascii: page.environment?.ascii === true,
    };
    if (this.#shown === null || signature(next) !== signature(this.#shown)) this.#publish(next);
  }

  #publish(next: Inspected | null): void {
    this.#shown = next;
    for (const listener of this.#listeners) listener();
  }
}

/** All of it but the number of the frame, which changes with each frame of the overlay. */
const signature = (shown: Inspected): string =>
  JSON.stringify(shown, (key, value: unknown) => (key === "frame" ? undefined : value));

function groundsIn({ commit }: Page, box: ConsoleBox | null): readonly string[] {
  const { nativeFrame } = commit;
  if (box === null || nativeFrame === undefined || nativeFrame === null) return [];
  const styleOf = styleReader();
  const found = new Set<string>();
  for (let row = Math.max(0, box.row); row < box.row + box.height; row += 1) {
    const start = row * nativeFrame.columns;
    const cells = nativeFrame.cells.slice(start + box.column, start + box.column + box.width);
    for (const { styleId } of cells) {
      const { background } = styleOf(styleId);
      if (background !== null) found.add(background);
    }
  }
  return [...found];
}

function pathOf(element: PageElement): readonly string[] {
  const path: string[] = [];
  for (let up: PageElement | null = element; up !== null; up = up.parent) path.push(up.id);
  return path;
}

function stepFrom(page: Page, element: PageElement, to: Step): PageElement | undefined {
  const { elements } = page;
  const beside = (list: readonly PageElement[], by: number): PageElement =>
    at(list, (list.indexOf(element) + by + list.length) % list.length);
  const around = elements.filter(({ parent }) => parent === element.parent);
  switch (to) {
    case "parent":
      return element.parent ?? undefined;
    case "child":
      return elements.find(({ parent }) => parent === element);
    case "before":
      return beside(around, -1);
    case "after":
      return beside(around, 1);
    case "next":
      return beside(elements, 1);
    case "previous":
      return beside(elements, -1);
    default:
      return unreachable(to);
  }
}
