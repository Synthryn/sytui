/** Enter and Space press nothing that was not on the screen when they came. */
import { useState, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button, CommandPalette, Dialog, Modal } from "../src/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

const HELD = 30;
const log: string[] = [];
let view: RenderResult;

function Opener({
  children,
}: {
  readonly children: (isOpen: boolean, setOpen: (open: boolean) => void) => ReactNode;
}): ReactElement {
  const [isOpen, setOpen] = useState(false);
  return (
    <div>
      <Button
        autoFocus
        onPress={() => {
          log.push("open");
          setOpen(true);
        }}
      >
        open
      </Button>
      {children(isOpen, setOpen)}
    </div>
  );
}

const confirm = (
  <Opener>
    {(isOpen, setOpen) => (
      <Modal isOpen={isOpen} onOpenChange={setOpen}>
        <Dialog aria-label="Sure">
          <Button autoFocus onPress={() => log.push("confirm")}>
            grant
          </Button>
          <Button>cancel</Button>
        </Dialog>
      </Modal>
    )}
  </Opener>
);

const palette = (
  <Opener>
    {(isOpen, setOpen) => (
      <CommandPalette
        isOpen={isOpen}
        onOpenChange={setOpen}
        sources={[
          {
            id: "all",
            title: "All",
            items: [
              { id: "delete", label: "Delete" },
              { id: "abc", label: "abc" },
            ],
          },
        ]}
        onAction={(item) => log.push(item.id)}
      />
    )}
  </Opener>
);

const show = async (page: ReactElement): Promise<void> => {
  view = await render(page, { columns: 60, rows: 20 });
};

describe("a press that comes before its target is shown", () => {
  afterEach(async () => {
    await view.unmount();
    log.length = 0;
  });

  // A space is read together with what stands before it; the name "{Space}" is a read of its own.
  describe.each(["{Enter}", " "])("%j", (key) => {
    it("pressed again before the dialog is shown does nothing, and works at once after that", async () => {
      await show(confirm);
      await view.user.keyboard(`{Enter}${key}${key}${key}`);
      expect(log).toEqual(["open"]);
      await view.user.advanceTime(300);
      await view.user.keyboard(key);
      expect(log).toEqual(["open", "confirm"]);
    });

    it("held on from before the dialog is shown does nothing until it was let go", async () => {
      await show(confirm);
      await view.user.keyboard(`{Enter}${key}`);
      for (let repeats = 0; repeats < 30; repeats += 1) {
        await view.user.advanceTime(HELD);
        await view.user.keyboard(key);
      }
      expect(log).toEqual(["open"]);
      await view.user.advanceTime(300);
      await view.user.keyboard(key);
      expect(log).toEqual(["open", "confirm"]);
    });

    it("does not press the button of a dialog that an arrow went to before", async () => {
      await show(confirm);
      await view.user.keyboard(`{Enter}{ArrowDown}${key}`);
      expect(log).toEqual(["open"]);
    });
  });

  it("Enter after the dialog is shown confirms without a pause", async () => {
    await show(confirm);
    await view.user.keyboard("{Enter}");
    await view.user.keyboard("{Enter}");
    expect(log).toEqual(["open", "confirm"]);
  });

  it("Escape closes a dialog that is not shown yet", async () => {
    await show(confirm);
    await view.user.keyboard("{Enter}{Escape}");
    await view.user.advanceTime(1000);
    expect(view.queryByText("grant")).toBeNull();
  });

  it("Enter does not press the opener again under a dialog that holds only text", async () => {
    await show(
      <Opener>
        {(isOpen, setOpen) => (
          <Modal isOpen={isOpen} onOpenChange={setOpen}>
            <Dialog aria-label="Note">only text</Dialog>
          </Modal>
        )}
      </Opener>,
    );
    await view.user.keyboard("{Enter}{Enter}{Enter}");
    expect(log).toEqual(["open"]);
  });

  describe("a command palette that is not shown yet", () => {
    it("runs nothing for a second Enter", async () => {
      await show(palette);
      await view.user.keyboard("{Enter}{Enter}");
      expect(log).toEqual(["open"]);
    });

    it("runs the match for typed text and Enter", async () => {
      await show(palette);
      await view.user.keyboard("{Enter}abc{Enter}");
      expect(log).toEqual(["open", "abc"]);
    });

    it("takes the words of its keys as text", async () => {
      await show(palette);
      await view.user.keyboard("{Enter}enter");
      await view.user.advanceTime(300);
      expect(view.queryByText("enter")).not.toBeNull();
    });

    it("runs what an arrow went to", async () => {
      await show(palette);
      await view.user.keyboard("{Enter}{ArrowDown}{Enter}");
      expect(log).toEqual(["open", "abc"]);
    });
  });

  it("Tab and Enter read together press the button Tab went to", async () => {
    await show(
      <div>
        <Button autoFocus>one</Button>
        <Button onPress={() => log.push("two")}>two</Button>
      </div>,
    );
    await view.user.keyboard("{Tab}{Tab}{Enter}");
    expect(log).toEqual(["two"]);
  });
});
