import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../src/components/button/button.ts";
import { Dialog } from "../src/components/dialog/dialog.ts";
import { Modal } from "../src/components/modal/modal.ts";
import { ModalOverlay } from "../src/components/modal/modal-overlay.ts";
import { render, type RenderResult } from "../src/testing.ts";

const opened = vi.hoisted(() => vi.fn<(address: string) => boolean>(() => true));
vi.mock(import("../src/terminal-services/open-address.ts"), async (original) => ({
  ...(await original()),
  openAddress: opened,
}));

/** The confirm is written before the dialog that opens it. */
function App(props: { readonly confirm: ReactNode }) {
  const [isEditing, setEditing] = useState(false);
  const [isAsking, setAsking] = useState(false);
  return (
    <div>
      <Button onPress={() => setEditing(true)}>edit</Button>
      <ModalOverlay isOpen={isAsking} onOpenChange={setAsking}>
        <Modal>
          <Dialog aria-label="Sure">{props.confirm}</Dialog>
        </Modal>
      </ModalOverlay>
      <ModalOverlay isOpen={isEditing} onOpenChange={setEditing}>
        <Modal>
          <Dialog aria-label="Edit">
            <Button onPress={() => setAsking(true)}>ask</Button>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </div>
  );
}

const rows = Array.from({ length: 30 }, (_, index) => (
  <div key={index}>{`row${String(index).padStart(2, "0")}`}</div>
));

describe("a confirm written before the dialog that opens it", () => {
  let view: RenderResult;
  const open = async (confirm: ReactNode): Promise<void> => {
    view = await render(<App confirm={confirm} />, { columns: 60, rows: 20 });
    await view.user.keyboard("{Tab}{Enter}");
    await view.user.keyboard("{Enter}");
  };

  afterEach(async () => {
    await view.unmount();
    opened.mockClear();
  });

  it("opens its links on a click", async () => {
    await open(<a href="https://example.test/">docs</a>);
    await view.user.press(view.getByText("docs"));
    expect(opened.mock.calls).toEqual([["https://example.test/"]]);
  });

  it.each<[string, () => Promise<void>]>([
    ["wheel", () => view.user.scroll(view.getByText("row01"), 2)],
    ["page keys", () => view.user.keyboard("{PageDown}")],
  ])("scrolls with the %s", async (_, scroll) => {
    await open(
      <div className="h-[96px] overflow-y-auto" tabIndex={0}>
        {rows}
      </div>,
    );
    expect(view.frame()).toContain("row00");
    await scroll();
    expect(view.frame()).not.toContain("row00");
  });

  it("gives the focus back to the dialog when it closes, and that one to the page", async () => {
    await open(<Button slot="close">no</Button>);
    await view.user.keyboard("{Enter}");
    expect(view.focused()?.name).toBe("ask");
    await view.user.keyboard("{Escape}");
    expect(view.focused()?.name).toBe("edit");
  });
});
