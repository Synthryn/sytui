import type { Box } from "./box.ts";
import type { Engine } from "./engine.ts";
import { createPage, type Step } from "./page.ts";
import type { Report } from "./report.ts";
import { openPage, type PageSession, type Size } from "./session.ts";

/** One moment of a page in use. */
export interface Moment {
  readonly step: number;
  /** What was done since the moment before. */
  readonly did: string;
  readonly root: Box;
  readonly size: Size;
  readonly session: PageSession;
  readonly report: Report;
  /** Whether an element has or had the focus, which a field remembers by its cursor. */
  readonly hadFocus: boolean;
}

const told = (steps: readonly Step[]): string =>
  steps.map((step) => JSON.stringify(step)).join(" ");

/** Half of the pages are laid out as on a terminal that draws pictures. */
export const drawsPictures = (seed: number): boolean => seed % 2 === 0;

/** Plays the page of `seed` and shows each of its moments to `look`. */
export async function play(
  engine: Engine,
  seed: number,
  steps: number,
  look: (moment: Moment) => Promise<void> | void,
  odd = false,
): Promise<void> {
  const page = createPage(seed);
  const session = await openPage(engine, {
    ...page.size(),
    root: page.root(),
    pictures: drawsPictures(seed),
    odd,
  });
  try {
    let hadFocus = false;
    const show = async (step: number, did: string): Promise<void> => {
      const report = session.report();
      hadFocus ||= report.focused.length > 0;
      const [root, size] = [page.root(), page.size()];
      await look({ step, did, root, size, session, report, hadFocus });
    };
    await show(0, "");
    for (let step = 1; step <= steps; step += 1) {
      const next = page.next();
      hadFocus ||= next.some((taken) => taken.do === "focus");
      await session.take(next, page.root());
      await show(step, told(next));
    }
  } finally {
    await session.close();
  }
}
