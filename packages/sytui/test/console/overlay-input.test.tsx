import { afterEach, describe, expect, it } from "vitest";
import { closeConsoled, consoled, KEYS, type ConsoledApp } from "./overlay-app.tsx";

const PHASES = { press: 1, repeat: 2, release: 3 } as const;
type Phase = keyof typeof PHASES;

/** Keys as a terminal sends them that tells how long each is held. */
const escape = (phase: Phase): string => `\u001b[27;1:${PHASES[phase]}u`;
const down = (phase: Phase): string => `\u001b[1;1:${PHASES[phase]}B`;
const f12 = (phase: Phase, shift: "shift" | "" = ""): string =>
  `\u001b[24;${shift === "" ? 1 : 2}:${PHASES[phase]}~`;

const isOpen = (app: ConsoledApp): boolean => app.seen().at(-1)?.includes("Esc close") === true;

/** An app that writes down each key it gets. */
async function listening(): Promise<{ readonly app: ConsoledApp; readonly told: string[] }> {
  const told: string[] = [];
  const app = await consoled(
    <main
      className="flex flex-col"
      onKeyDown={({ key, repeat }) => void told.push(`${repeat ? "repeat" : "press"} ${key}`)}
      onKeyUp={({ key }) => void told.push(`release ${key}`)}
    >
      <button autoFocus>Save</button>
      <p>Total</p>
    </main>,
  );
  return { app, told };
}

async function type(app: ConsoledApp, ...keys: readonly string[]): Promise<void> {
  for (const key of keys) await app.type(key);
}

describe.skipIf(process.platform === "win32")(
  "a key held while the element inspector opens or closes",
  () => {
    afterEach(closeConsoled);

    it.each([
      ["Escape", [escape("press"), escape("repeat"), escape("repeat"), escape("release")]],
      [
        "shift+f12",
        [
          f12("press", "shift"),
          f12("repeat", "shift"),
          f12("repeat", "shift"),
          f12("release", "shift"),
        ],
      ],
      [
        "shift+f12, Shift first",
        [f12("press", "shift"), f12("repeat", "shift"), f12("repeat"), f12("release")],
      ],
    ])("never reaches the app when it closed the inspector: %s", async (_name, strokes) => {
      const { app, told } = await listening();
      await type(app, KEYS.toggle, f12("release", "shift"));
      expect(isOpen(app)).toBe(true);

      await type(app, ...strokes);

      expect(isOpen(app)).toBe(false);
      expect(told).toEqual([]);
      await type(app, escape("press"), escape("repeat"), escape("release"));
      expect(told).toEqual(["press Escape", "repeat Escape", "release Escape"]);
    });

    it("stays the app's when it was down before the inspector opened", async () => {
      const { app, told } = await listening();
      await type(app, down("press"), f12("press", "shift"), f12("release", "shift"));
      const before = app.seen();

      await type(app, down("repeat"), down("repeat"));
      expect(app.seen()).toEqual(before);
      expect(told).toEqual(["press ArrowDown"]);

      await type(app, down("release"));
      expect(told).toEqual(["press ArrowDown", "release ArrowDown"]);
      await type(app, down("press"));
      expect(told).toHaveLength(2);
    });

    it("goes on in the app once the inspector closed again", async () => {
      const { app, told } = await listening();
      await type(app, down("press"), KEYS.toggle, down("repeat"), KEYS.escape);

      await type(app, down("repeat"), down("release"));

      expect(told).toEqual(["press ArrowDown", "repeat ArrowDown", "release ArrowDown"]);
    });
  },
);
