/** @jsxImportSource @synthryn/sytui */
import { Activity, Suspense, use, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../src/index.ts";
import { mount, unmountAll } from "./components/support.ts";

const pending = new Promise<never>(() => undefined);
const Pending = (): ReactElement => use(pending);

type Press = () => void;
const button = (press: Press, className = ""): ReactElement => (
  <Button className={className} onPress={press}>
    second
  </Button>
);

/** Ways to have a button on the page that nobody sees. */
const gone: readonly (readonly [string, (press: Press) => ReactNode])[] = [
  ["hidden", (press) => button(press, "hidden")],
  ["in a hidden box", (press) => <div className="hidden">{button(press)}</div>],
  [
    "deep in a hidden box",
    (press) => (
      <div className="hidden">
        <div>{button(press)}</div>
      </div>
    ),
  ],
  ["without width and height", (press) => button(press, "w-0 h-0 min-w-0 min-h-0 p-0 border-0")],
  ["in a hidden Activity", (press) => <Activity mode="hidden">{button(press)}</Activity>],
  [
    "in a Suspense that waits",
    (press) => (
      <Suspense fallback={null}>
        {button(press)}
        <Pending />
      </Suspense>
    ),
  ],
];

/** Ways to have it there although it is not in view, or not seen. */
const reachable: readonly (readonly [string, (press: Press) => ReactNode])[] = [
  ["for screen readers only", (press) => button(press, "sr-only")],
  ["transparent", (press) => button(press, "opacity-0")],
  [
    "in a box without height that it reaches out of",
    (press) => <div className="h-0 shrink-0">{button(press)}</div>,
  ],
];

const page = (pressed: string[], second: ReactNode, room = ""): ReactElement => (
  <div className="flex flex-col">
    <Button onPress={() => pressed.push("first")}>first</Button>
    <div className={`shrink-0 ${room}`} />
    {second}
    <div className="h-[9lh] shrink-0" />
    <Button onPress={() => pressed.push("third")}>third</Button>
    <Button onPress={() => pressed.push("fourth")}>fourth</Button>
  </div>
);

describe("Tab and Enter", () => {
  afterEach(unmountAll);

  // Twelve rows are fewer than the page has, thirty are more.
  const screens = [12, 30];

  it.each(gone.flatMap(([name, second]) => screens.map((rows) => ({ name, rows, second }))))(
    "pass over a button $name on $rows rows",
    async ({ rows, second }) => {
      const pressed: string[] = [];
      const view = await mount(
        page(
          pressed,
          second(() => pressed.push("second")),
        ),
        {
          columns: 40,
          rows,
        },
      );
      for (let step = 0; step < 3; step += 1) await view.user.keyboard("{Tab}{Enter}");
      expect(pressed).toEqual(["first", "third", "fourth"]);
    },
  );

  it.each(reachable.flatMap(([name, second]) => screens.map((rows) => ({ name, rows, second }))))(
    "reach a button $name on $rows rows",
    async ({ rows, second }) => {
      const pressed: string[] = [];
      const view = await mount(
        page(
          pressed,
          second(() => pressed.push("second")),
        ),
        {
          columns: 40,
          rows,
        },
      );
      for (let step = 0; step < 3; step += 1) await view.user.keyboard("{Tab}{Enter}");
      expect(pressed).toEqual(["first", "second", "third"]);
    },
  );

  it("reach a button below the screen from when it is no longer hidden until it is again", async () => {
    const pressed: string[] = [];
    const scene = (className: string): ReactElement =>
      page(
        pressed,
        button(() => pressed.push("second"), className),
        "h-[20lh]",
      );
    const options = { columns: 40, rows: 12 };
    const view = await mount(scene("hidden"), options);
    const round = async (): Promise<string[]> => {
      pressed.length = 0;
      for (let step = 0; step < 3; step += 1) await view.user.keyboard("{Tab}{Enter}");
      return [...pressed];
    };
    expect(await round()).toEqual(["first", "third", "fourth"]);
    await view.rerender(scene(""));
    expect(await round()).toEqual(["first", "second", "third"]);
    await view.rerender(scene("hidden"));
    expect(await round()).toEqual(["fourth", "first", "third"]);
  });
});
