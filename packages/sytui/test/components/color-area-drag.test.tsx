import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ColorArea } from "../../src/components/color-area/index.ts";
import { ColorThumb } from "../../src/components/color-thumb/index.ts";
import type { encodePng } from "../../src/components/shared/png.ts";
import type { Color } from "../../src/components/shared/color.ts";
import { mount, unmountAll } from "./support.ts";

const encoded = vi.hoisted(() => ({ count: 0 }));

vi.mock("../../src/components/shared/png.ts", async (importOriginal) => {
  const original = await importOriginal<{ encodePng: typeof encodePng }>();
  return {
    ...original,
    encodePng: (...args: Parameters<typeof encodePng>) => {
      encoded.count += 1;
      return original.encodePng(...args);
    },
  };
});

describe("ColorArea drag", () => {
  afterEach(unmountAll);

  it("rebuilds the gradient picture once, not on every pointer move, and ends on the last cell", async () => {
    const changes: Color[] = [];
    const view = await mount(
      h(
        ColorArea,
        {
          defaultValue: "hsb(210, 50%, 50%)",
          colorSpace: "hsb",
          xChannel: "saturation",
          yChannel: "brightness",
          onChange: (next: Color) => changes.push(next),
        },
        h(ColorThumb),
      ),
      { columns: 40, rows: 14 },
    );
    const built = encoded.count;
    expect(built).toBe(1);
    await view.user.pointer({ column: 0, row: 0, action: "down" });
    for (let column = 1; column < 32; column += 1) {
      await view.user.pointer({ column, row: column % 12, action: "move" });
    }
    await view.user.pointer({ column: 31, row: 11, action: "move" });
    await view.user.pointer({ column: 31, row: 11, action: "up" });
    expect(changes.length).toBeGreaterThan(10);
    expect(encoded.count).toBe(built);
    expect(changes.at(-1)?.getChannelValue("saturation")).toBe(100);
    expect(changes.at(-1)?.getChannelValue("brightness")).toBe(0);
  });
});
