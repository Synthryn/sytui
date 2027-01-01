/** @jsxImportSource @synthryn/sytui */
import type { ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle } from "../src/react/index.ts";
import { closeApps, engineHit, open, type WatchedApp } from "./console/page-app.tsx";
import { eventually } from "./support/eventually.ts";

const SIZE = { columns: 32, rows: 12 };
const LINES = 30;
const INNER_LINES = 8;

interface Place {
  readonly outer: number;
  readonly inner: number;
  readonly covered: boolean;
  /** Whether the head stays while the list scrolls. */
  readonly pinned?: boolean;
}

/** What the page tells while a frame is being taken over, before anything else has read it. */
interface Watcher {
  readonly handles: Map<string, DirectHandle>;
  moved: () => void;
}

const watcher = (): Watcher => ({ handles: new Map(), moved: () => undefined });

const startAt = (offsetRow: number) => ({ offsetRow });

/** A list with a pinned head, a list inside it, buttons and something drawn over it. */
function page(
  { covered, pinned = true }: Pick<Place, "covered" | "pinned">,
  { handles, ...watched }: Watcher,
  moved: () => void = watched.moved,
  mountedAt: Pick<Place, "outer" | "inner"> = { outer: 0, inner: 0 },
): ReactElement {
  const keep = (name: string) => (handle: DirectHandle | null) => {
    if (handle !== null) handles.set(name, handle);
  };
  const named = (name: string) => ({ "data-testid": name, ref: keep(name) });
  return (
    <div className="relative flex h-full w-full flex-col">
      <div
        {...named("list")}
        {...startAt(mountedAt.outer)}
        className="h-[128px] shrink-0 overflow-y-auto"
        onLayoutChange={moved}
      >
        <div
          {...named("head")}
          className={`${pinned ? "sticky top-0 z-10" : ""} h-[16px] shrink-0 bg-red-500`}
        >
          head
        </div>
        {Array.from({ length: LINES }, (_, line) => (
          <div key={line} {...named(`line ${line}`)} className="flex h-[16px] shrink-0">
            <span {...named(`text ${line}`)}>{`line ${line} `}</span>
            <button {...named(`button ${line}`)}>go</button>
          </div>
        )).toSpliced(
          4,
          0,
          <div
            key="inner"
            {...named("inner")}
            {...startAt(mountedAt.inner)}
            className="h-[48px] shrink-0 overflow-y-auto"
          >
            {Array.from({ length: INNER_LINES }, (_, line) => (
              <div key={line} {...named(`inner ${line}`)} className="h-[16px] shrink-0">
                {`inner ${line}`}
              </div>
            ))}
          </div>,
        )}
      </div>
      {covered && (
        <div {...named("cover")} className="absolute left-4 top-[32px] z-20 h-[32px] w-20">
          cover
        </div>
      )}
      <p>foot</p>
    </div>
  );
}

const nameOf = (app: WatchedApp) => {
  const names = new Map(app.list().map(({ id, testId, tag }) => [id, testId ?? tag]));
  return (id: string | undefined) => (id === undefined ? "nobody" : names.get(id));
};

/** Everyone who reads where things are, each alone. */
const READERS = {
  inspect: (app: WatchedApp) =>
    app.list().map(({ testId, tag, box, shown, visibility, scroll }) => ({
      name: testId ?? tag,
      box,
      shown,
      visibility,
      scroll,
    })),
  "the hit test": (app: WatchedApp) => {
    const hits: (string | undefined)[] = [];
    for (let row = 0; row < SIZE.rows; row += 1) {
      for (let column = 0; column < SIZE.columns; column += 1) {
        hits.push(engineHit(app, column, row));
      }
    }
    return hits.map(nameOf(app));
  },
  "a question for a cell": (app: WatchedApp) =>
    Array.from({ length: SIZE.rows }, (_, row) =>
      app.list({ at: { column: 9, row } }).map(({ testId, tag, box }) => [testId ?? tag, box]),
    ),
} satisfies Record<string, (app: WatchedApp) => unknown>;

const rectsOf = ({ handles }: Watcher, covered: boolean) =>
  [...handles]
    .filter(([name]) => covered || name !== "cover")
    .map(([name, handle]) => [name, handle.getRect()] as const)
    .toSorted(([a], [b]) => a.localeCompare(b));

function random(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}

const jump = (watched: Watcher, name: string, row: number): void =>
  watched.handles.get(name)?.scrollTo({ row, column: 0 }, { smooth: false });

/** Scrolls both lists, and now and then puts the cover on or off in the same turn. */
async function goTo(app: WatchedApp, watched: Watcher, from: Place, to: Place): Promise<void> {
  jump(watched, "list", to.outer);
  jump(watched, "inner", to.inner);
  const changes = from.covered === to.covered ? [] : [app.rerender(page(to, watched))];
  await Promise.all([...changes, app.type("")]);
}

/** The page mounted where the other one scrolled to. */
async function afresh(place: Place) {
  const watched = watcher();
  const app = await open(page(place, watched, undefined, place), SIZE);
  return { app, watched };
}

const placesFrom = (seed: number): readonly Place[] => {
  const below = random(seed);
  return Array.from({ length: 8 }, () => ({
    outer: below(26),
    inner: below(INNER_LINES - 2),
    covered: below(3) > 0,
  }));
};

describe("the first read after a scroll", () => {
  afterEach(closeApps);

  it.each(Object.entries(READERS))("is right for %s", async (_name, read) => {
    const watched = watcher();
    let here: Place = { outer: 0, inner: 0, covered: true };
    const app = await open(page(here, watched), SIZE);
    for (const place of placesFrom(7)) {
      await goTo(app, watched, here, place);
      here = place;
      const found = read(app);
      expect(found).toEqual(read((await afresh(place)).app));
    }
  });

  it("is right for an element's own place, asked while the frame is taken over", async () => {
    const watched = watcher();
    let here: Place = { outer: 0, inner: 0, covered: true };
    let told: ReturnType<typeof rectsOf> = [];
    watched.moved = () => {
      told = rectsOf(watched, here.covered);
    };
    const app = await open(page(here, watched), SIZE);
    for (const place of placesFrom(3).filter(({ covered }) => covered)) {
      const from = here;
      here = place;
      await goTo(app, watched, from, place);
      expect(told).toEqual(rectsOf((await afresh(place)).watched, place.covered));
    }
  });

  it("is right for a focus that has to be brought into view", async () => {
    const watched = watcher();
    const app = await open(page({ covered: false, pinned: false }, watched), SIZE);
    for (const [from, line] of [
      [22, 6],
      [3, 27],
      [9, 20],
      [25, 1],
    ] as const) {
      jump(watched, "list", from);
      await app.type("");
      watched.handles.get(`button ${line}`)?.focus();
      await app.type("");
      // The list glides there.
      const button = await eventually(() => {
        const [found] = app.list({ testId: `button ${line}` });
        expect(found).toMatchObject({ focused: true, visibility: "visible" });
        return found;
      });
      expect(engineHit(app, Number(button?.shown?.column), Number(button?.shown?.row))).toBe(
        button?.id,
      );
    }
  });
});
