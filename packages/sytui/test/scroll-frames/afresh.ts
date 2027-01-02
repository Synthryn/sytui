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
  { root, size, session, report, hadFocus }: Moment,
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
  // A selection colours the cells it covers. The focus is not given to the page opened afresh, and
  // it scrolls the text of a field and decides where a press goes.
  const isPlain = report.selected.length === 0;
  return differences(report, expected, [
    "elements",
    "hits",
    ...(hadFocus ? [] : (["pressed", "text"] as const)),
    ...(isPlain && !hadFocus ? (["colors"] as const) : []),
  ]);
}
