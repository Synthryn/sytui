// In each direction a scroll box goes to a hidden box around the field first, and from there to
// the field, which so is always in view as far as there is room for it.
import { describe, expect, it } from "vitest";
import { ENGINE } from "./engine.ts";
import { FOCUS_SCENES, startOf } from "./focus-scenes.ts";
import { openPage } from "./session.ts";

describe("the focus brings a field into view", () => {
  it.each(FOCUS_SCENES)("$name", async (scene) => {
    const { size, pictures, root, field } = scene;
    const page = await openPage(ENGINE, {
      ...size,
      pictures,
      root,
      startAt: startOf(scene),
    });
    await page.take([{ do: "focus", id: field }], root);
    const moved = [...page.offsets()].filter(([, { row, column }]) => row + column > 0);
    const { elements } = page.report();
    await page.close();
    expect(Object.fromEntries(moved)).toEqual(scene.offsets);
    expect(elements[`b${String(field)}`]).toContain(`; shown ${scene.shown} `);
  });
});
