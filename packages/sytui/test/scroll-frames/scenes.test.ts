import { describe, expect, it } from "vitest";
import { ENGINE } from "./engine.ts";
import { SCENES, type Scene } from "./scenes.ts";
import { openPage, type PageSession } from "./session.ts";

/** What box `id` comes to, told as `scene` tells it. */
function endOf(page: PageSession, scene: Scene, id: number): Scene["ends"][number] {
  const end = scene.ends[id];
  if (end !== undefined && "at" in end) {
    const { row = -1, column = -1 } = page.offsets().get(id) ?? {};
    return { at: { row, column } };
  }
  const told = page.report().elements[`b${String(id)}`] ?? "";
  return { shows: /shown (none|\S+ \d+x\d+)/u.exec(told)?.[1] ?? "no such box" };
}

/** Plays `scene` and tells what its boxes come to. */
async function play(scene: Scene): Promise<Scene["ends"]> {
  const { size, pictures = false, root, start = {}, moves } = scene;
  const starts = new Map(Object.entries(start));
  const page = await openPage(ENGINE, {
    ...size,
    root,
    pictures,
    ...(starts.size > 0 ? { startAt: (id: number) => starts.get(String(id)) } : {}),
  });
  try {
    let shown = root;
    for (const move of moves) {
      shown = move.root ?? shown;
      await page.take(move.steps, shown);
    }
    const ids = Object.keys(scene.ends).map(Number);
    return Object.fromEntries(ids.map((id) => [id, endOf(page, scene, id)]));
  } finally {
    await page.close();
  }
}

describe("scroll boxes stand where they have to", () => {
  it.each(SCENES)("with $name", async (scene) => {
    expect(await play(scene)).toEqual(scene.ends);
  });
});
