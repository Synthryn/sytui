import { holdsLooseFixedBox } from "./box.ts";
import { differences } from "./difference.ts";
import type { Engine } from "./engine.ts";
import { drawsPictures, type Moment } from "./play.ts";
import { openPage } from "./session.ts";

/**
 * What `moment` of the page of `seed` tells about positions that the same page does not tell when
 * it is opened at the same offsets, where nothing is kept from a frame before.
 */
export async function differencesFromAfresh(
  engine: Engine,
  seed: number,
  { root, size, session, report }: Moment,
): Promise<readonly string[]> {
  if (holdsLooseFixedBox(root)) return [];
  const offsets = session.offsets();
  const opened = await openPage(engine, {
    ...size,
    root,
    pictures: drawsPictures(seed),
    startAt: (id) => offsets.get(id),
  });
  const expected = opened.report();
  await opened.close();
  const parts = ["elements", "hits", "pressed", "text"] as const;
  // A selection colours the cells it covers.
  const withColors = report.selected.length === 0 ? [...parts, "colors" as const] : parts;
  return differences(report, expected, withColors);
}
