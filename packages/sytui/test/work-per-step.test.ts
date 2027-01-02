import { createElement as h, memo, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Button,
  Dialog,
  DialogTrigger,
  Input,
  Modal,
  ModalOverlay,
  Popover,
} from "../src/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

const SIZE = { columns: 60, rows: 20 };
const PAGES = [200, 2_000] as const;

type Over = "nothing" | "popover" | "modal";

const Rows = memo(({ count }: { count: number }) =>
  h(
    "div",
    null,
    Array.from({ length: count }, (_, row) =>
      h("div", { key: row, className: "w-full" }, `row ${row}`),
    ),
  ),
);

/** Each letter typed changes what the dialog holds and how wide that is. */
function Question(): ReactElement {
  const [answer, setAnswer] = useState("");
  return h(
    "div",
    { className: "flex flex-col items-start" },
    h(Input, { "aria-label": "answer", autoFocus: true, value: answer, onChange: setAnswer }),
    h("div", null, `so ${answer}`),
  );
}

const OVERLAYS: Readonly<Record<Over, ReactElement | null>> = {
  nothing: null,
  popover: h(
    DialogTrigger,
    { isOpen: true },
    h(Button, null, "Menu"),
    h(Popover, { isNonModal: true }, h(Dialog, { "aria-label": "menu" }, h("div", null, "one"))),
  ),
  modal: h(
    ModalOverlay,
    { isOpen: true },
    h(Modal, null, h(Dialog, { "aria-label": "question" }, h(Question))),
  ),
};

const page = (count: number, over: Over, step: number): ReactElement =>
  h(
    "div",
    { className: "flex flex-col w-full h-full" },
    h("div", { className: "flex flex-row" }, OVERLAYS[over], h("div", null, `step ${step % 10}`)),
    h(
      "div",
      { className: "overflow-y-auto grow min-h-0 w-full", role: "group", "aria-label": "list" },
      h(Rows, { count }),
    ),
  );

const WALKS = [
  "every",
  "filter",
  "find",
  "findIndex",
  "flatMap",
  "forEach",
  "map",
  "reduce",
  "some",
  Symbol.iterator,
] as const;

/**
 * The entries `run` reads by walking arrays as long as the page, but for what the queries here are
 * told. A spy walks arrays itself, so the methods are wrapped by hand while `run` runs.
 */
async function entriesWalked(run: () => Promise<void>): Promise<number> {
  let entries = 0;
  const restore = WALKS.map((name) => {
    const own = Reflect.getOwnPropertyDescriptor(Array.prototype, name);
    const walk: unknown = own?.value;
    if (own === undefined || typeof walk !== "function") throw new Error(`no ${String(name)}`);
    const counted = function counted(this: unknown, ...args: unknown[]): unknown {
      const length = Array.isArray(this) ? this.length : 0;
      if (length >= PAGES[0] && new Error().stack?.includes("frame-accessibility") !== true) {
        entries += length;
      }
      return Reflect.apply(walk, this, args);
    };
    Reflect.defineProperty(Array.prototype, name, { ...own, value: counted });
    return () => Reflect.defineProperty(Array.prototype, name, own);
  });
  try {
    await run();
  } finally {
    for (const undo of restore) undo();
  }
  return entries;
}

const views: RenderResult[] = [];

type Step = "text" | "row" | "wheel" | "letter" | "click";

/** The entries one `step` walks for each row of the page: how much more a longer page costs. */
async function walkedPerRow(over: Over, step: Step, sessions = 1): Promise<number> {
  const walked: number[] = [];
  for (const count of PAGES) {
    const open: { view: RenderResult; act: (turn: number) => Promise<void> }[] = [];
    for (let session = 0; session < sessions; session += 1) {
      const view = await render(page(count, over, 0), SIZE);
      views.push(view);
      const list = step === "wheel" ? view.getByRole("group", { name: "list" }) : undefined;
      const answer = step === "click" ? view.getByRole("textbox", { name: "answer" }) : undefined;
      const act = async (turn: number): Promise<void> => {
        if (list !== undefined) await view.user.scroll(list, 1);
        else if (answer !== undefined) await view.user.press(answer);
        else if (step === "letter") await view.user.type("a");
        else await view.rerender(page(step === "row" ? count + turn : count, over, turn));
      };
      open.push({ view, act });
    }
    const turns = async (from: number, to: number): Promise<void> => {
      for (let turn = from; turn < to; turn += 1) for (const { act } of open) await act(turn);
    };
    await turns(1, 4);
    walked.push((await entriesWalked(() => turns(4, 6))) / 2 / sessions);
  }
  const [short = 0, long = 0] = walked;
  return (long - short) / (PAGES[1] - PAGES[0]);
}

/** A row is a box and its text. Two lists of both are compared entry by entry, or one is copied. */
const PLAIN_PAGE = 4;

describe("the work of a step on a long page", () => {
  afterEach(async () => {
    for (const view of views.splice(0)) await view.unmount();
  });
  it("walks the page no further for a step on a long page than comparing its lists takes", async () => {
    expect(await walkedPerRow("nothing", "text")).toBeLessThanOrEqual(PLAIN_PAGE);
    expect(await walkedPerRow("nothing", "wheel")).toBeLessThanOrEqual(PLAIN_PAGE / 2);
  });

  it.each([
    ["popover", "text", PLAIN_PAGE],
    ["popover", "wheel", PLAIN_PAGE / 2],
    ["modal", "text", PLAIN_PAGE],
    ["modal", "letter", PLAIN_PAGE],
    ["modal", "click", PLAIN_PAGE],
  ] as const)("walks no more of the page with a %s open: %s", async (over, step, plain) => {
    expect(await walkedPerRow(over, step)).toBeLessThanOrEqual(plain);
  });

  it("walks no more of a page when another session takes turns with it", async () => {
    expect(await walkedPerRow("nothing", "text", 2)).toBeLessThanOrEqual(PLAIN_PAGE);
    expect(await walkedPerRow("nothing", "wheel", 2)).toBeLessThanOrEqual(PLAIN_PAGE / 2);
    const alone = await walkedPerRow("nothing", "row");
    expect(await walkedPerRow("nothing", "row", 2)).toBeLessThanOrEqual(alone);
  });
});
