import {
  createElement,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it } from "vitest";
import { CalendarDate } from "@internationalized/date";
import {
  Button,
  DateField,
  DateInput,
  DateSegment,
  Dialog,
  DialogTrigger,
  Input,
  Modal,
  SearchField,
  TextField,
  TextArea,
} from "../src/index.ts";
import { getFocused } from "../src/direct-focus.ts";
import type { DirectHandle } from "../src/react/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

let view: RenderResult | null = null;

const mount = async (tree: ReactNode, columns = 80, rows = 24): Promise<RenderResult> =>
  (view = await render(tree, { columns, rows }));

const onDash =
  (run: () => void) =>
  (event: { key: string; preventDefault(): void }): void => {
    if (event.key !== "-") return;
    event.preventDefault();
    run();
  };

const modalPage = (dismissable: boolean, log: string[]): ReactElement =>
  createElement(
    "div",
    { className: "flex flex-col w-full h-full", tabIndex: 0 },
    createElement(
      DialogTrigger,
      { onOpenChange: (open: boolean) => log.push(`open:${String(open)}`) },
      createElement(Button, null, "Rename"),
      createElement(
        Modal,
        { isDismissable: dismissable },
        createElement(
          Dialog,
          { "aria-label": "Rename" },
          createElement("span", null, "Some text"),
          createElement(Button, null, "Save"),
        ),
      ),
    ),
  );

/** Step 1 swaps in a search field that takes the focus; every other step focuses the key field. */
function Steps({ log }: { readonly log: string[] }): ReactElement {
  const [step, setStep] = useState(0);
  const keys = useRef<DirectHandle>(null);
  const search = useRef<DirectHandle>(null);
  useLayoutEffect(() => (search.current ?? keys.current)?.focus());
  const next = (from: string): void => {
    log.push(from);
    void Promise.resolve().then(() => setStep((at) => at + 1));
  };
  return (
    <div>
      <TextArea
        ref={keys}
        aria-label="Keys"
        isReadOnly
        value=""
        onKeyDown={(event) => {
          event.preventDefault();
          next("keys");
        }}
      />
      {step === 1 ? (
        <SearchField
          aria-label="Search"
          onChange={(value) => log.push(value)}
          onSubmit={() => next("search")}
        >
          <Input ref={search} />
        </SearchField>
      ) : null}
    </div>
  );
}

describe("focus and pointer faults the testing API did not show", () => {
  afterEach(async () => {
    await view?.unmount();
    view = null;
  });

  describe("a press beside an open modal whose page is focusable", () => {
    it("keeps focus in the modal on its text and on the backdrop", async () => {
      const log: string[] = [];
      const { user, getByText } = await mount(modalPage(false, log));
      await user.press(getByText("Rename"));
      const inside = getFocused();
      expect(inside).not.toBeNull();
      await user.press(getByText("Some text"));
      await user.pointer({ column: 1, row: 22 });
      expect(getFocused()).toBe(inside);
      expect(log).toEqual(["open:true"]);
    });

    it("still dismisses a dismissable modal", async () => {
      const log: string[] = [];
      const { user, getByText, queryByText } = await mount(modalPage(true, log));
      await user.press(getByText("Rename"));
      await user.pointer({ column: 1, row: 22 });
      expect(log).toEqual(["open:true", "open:false"]);
      expect(queryByText("Some text")).toBeNull();
    });
  });

  describe("a focus request waiting for its publication", () => {
    it("counts as focus at once, so a second mover does not override it", async () => {
      const seen: (string | null | undefined)[] = [];
      const late = (): ReactElement =>
        createElement(
          "div",
          null,
          createElement(Button, { id: "first" }, "First"),
          createElement(Button, {
            id: "wanted",
            // Not published yet: the host refuses the move and applies it with this commit.
            ref: (handle: DirectHandle | null) => {
              handle?.focus();
              seen.push(getFocused()?.id);
            },
            children: "Wanted",
          }),
        );
      const { rerender } = await mount(createElement(Button, { id: "opener" }, "Opener"));
      await rerender(late());
      expect(seen.at(0)).toBe("wanted");
      expect(getFocused()?.id).toBe("wanted");
    });
  });

  describe("keys of one read after a handler moved focus", () => {
    it("types a date across the segments", async () => {
      const values: string[] = [];
      const { user } = await mount(
        createElement(DateField, {
          "aria-label": "Due",
          defaultValue: new CalendarDate(2026, 6, 10),
          onChange: (value: { toString(): string } | null) => values.push(String(value)),
          children: createElement(DateInput, {
            children: (segment) => createElement(DateSegment, { segment }),
          }),
        }),
      );
      await user.type("12312027");
      expect(values.at(-1)).toBe("2027-12-31");
    });

    it("splits text between two inputs where the handler moves focus", async () => {
      let second: DirectHandle | null = null;
      const typed = { one: "", two: "" };
      const { user } = await mount(
        createElement(
          "div",
          null,
          createElement(TextField, {
            "aria-label": "one",
            autoFocus: true,
            onChange: (value: string) => (typed.one = value),
            onKeyDown: onDash(() => second?.focus()),
            children: createElement(Input),
          }),
          createElement(TextField, {
            "aria-label": "two",
            onChange: (value: string) => (typed.two = value),
            children: createElement(Input, {
              ref: (handle: DirectHandle | null) => void (second = handle),
            }),
          }),
        ),
      );
      await user.type("ab-cd");
      expect(typed).toEqual({ one: "ab", two: "cd" });
    });
  });

  describe("keys of one read after a handler changed the step in a promise callback", () => {
    it("lets Enter press no step before that is on the screen", async () => {
      const log: string[] = [];
      const { user } = await mount(createElement(Steps, { log }));
      await user.keyboard("{Enter}{Enter}{Enter}{Enter}");
      expect(log).toEqual(["keys"]);
      await user.advanceTime(1000);
      await user.keyboard("{Enter}");
      await user.keyboard("{Enter}");
      expect(log).toEqual(["keys", "search", "keys"]);
    });

    it("types into the field the new step focuses", async () => {
      const log: string[] = [];
      const { user } = await mount(createElement(Steps, { log }));
      await user.keyboard("{Enter}a{Enter}{Enter}");
      expect(log).toEqual(["keys", "a", "search", "keys"]);
    });

    it("pastes into the field the new step focuses", async () => {
      const log: string[] = [];
      const { user } = await mount(createElement(Steps, { log }));
      await user.keyboard("{Enter}\u001b[200~pasted\u001b[201~{Enter}");
      expect(log).toEqual(["keys", "pasted", "search"]);
    });
  });

  describe("focus moved to a plain control outside a scroller's view", () => {
    it("scrolls it into view without a React commit", async () => {
      let box: DirectHandle | null = null;
      const { user, queryByText } = await mount(
        createElement(
          "div",
          {
            className: "w-64 h-20 overflow-y-auto flex flex-col",
            ref: (handle: DirectHandle | null) => void (box = handle),
          },
          Array.from({ length: 20 }, (_, index) =>
            createElement("button", { key: index, className: "shrink-0 h-4" }, `row${index}.`),
          ),
        ),
      );
      await user.keyboard("{Tab}");
      for (let step = 0; step < 8; step += 1) await user.keyboard("{Tab}");
      for (let step = 0; step < 20; step += 1) await user.advanceTime(16);
      expect((box as DirectHandle | null)?.getScroll()?.offset.row).toBe(4);
      expect(queryByText("row8.")).not.toBeNull();
    });

    it("still opens on the first control when that is below the fold", async () => {
      let box: DirectHandle | null = null;
      const { user } = await mount(
        createElement(
          "div",
          {
            className: "w-64 h-20 overflow-y-auto flex flex-col",
            ref: (handle: DirectHandle | null) => void (box = handle),
          },
          Array.from({ length: 12 }, (_, index) =>
            createElement("div", { key: index, className: "shrink-0 h-4" }, `text${index}`),
          ),
          createElement("button", { key: "first", className: "shrink-0 h-4" }, "first"),
        ),
      );
      for (let step = 0; step < 20; step += 1) await user.advanceTime(16);
      expect((box as DirectHandle | null)?.getScroll()?.offset.row).toBe(8);
    });
  });
});

async function openRename(child: ReactElement, log: string[]): Promise<RenderResult> {
  const rendered = await mount(
    createElement(
      DialogTrigger,
      { onOpenChange: (isOpen: boolean) => log.push(`open:${String(isOpen)}`) },
      createElement(Button, null, "Rename"),
      createElement(Modal, null, createElement(Dialog, { "aria-label": "Rename" }, child)),
    ),
  );
  await rendered.user.press(rendered.getByText("Rename"));
  return rendered;
}

const autoFocused = (label: string): ReactElement =>
  createElement(Input, { "aria-label": label, autoFocus: true });

describe("Escape from inside a modal", () => {
  afterEach(async () => {
    await view?.unmount();
    view = null;
  });

  it("closes the dialog from a text field", async () => {
    const log: string[] = [];
    const { user } = await openRename(createElement(TextField, null, autoFocused("name")), log);
    await user.keyboard("{Escape}");
    expect(log).toEqual(["open:true", "open:false"]);
  });

  it("clears a search field first and closes on the next Escape", async () => {
    const log: string[] = [];
    const { user } = await openRename(
      createElement(SearchField, { defaultValue: "abc" }, autoFocused("query")),
      log,
    );
    await user.keyboard("{Escape}");
    expect(log).toEqual(["open:true"]);
    await user.keyboard("{Escape}");
    expect(log).toEqual(["open:true", "open:false"]);
  });

  it("leaves the dialog open and focused when a child keeps the key", async () => {
    const log: string[] = [];
    const { user } = await openRename(
      createElement(Button, {
        autoFocus: true,
        onKeyDown: (event: { key: string }) => log.push(event.key),
      }),
      log,
    );
    const inside = getFocused();
    await user.keyboard("{Escape}{Tab}");
    expect(log.filter((entry) => entry.startsWith("open"))).toEqual(["open:true"]);
    expect(getFocused()).toBe(inside);
  });
});
