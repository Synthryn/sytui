import { describe, expect, it } from "vitest";
import { ENGINE } from "./engine.ts";
import { play } from "./play.ts";
import { watchPlaces } from "./told.ts";

describe("the places the host works out", () => {
  it.each([1, 2, 3, 4, 68, 70, 100_001, 100_002])(
    "are those of the engine on page %i",
    async (seed) => {
      const placedOtherwise = watchPlaces();
      await play(
        ENGINE,
        seed,
        6,
        ({ step, did }) => {
          expect(placedOtherwise(), `page ${String(seed)} step ${String(step)}: ${did}`).toEqual(
            [],
          );
        },
        true,
      );
    },
  );
});
