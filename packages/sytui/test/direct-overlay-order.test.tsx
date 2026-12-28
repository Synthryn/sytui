import { describe, expect, it } from "vitest";
import { useState } from "react";
import { Button } from "../src/components/button/button.ts";
import { Dialog } from "../src/components/dialog/dialog.ts";
import { Modal } from "../src/components/modal/modal.ts";
import { ModalOverlay } from "../src/components/modal/modal-overlay.ts";
import { render } from "../src/testing.ts";

function App(props: { onDiscard: () => void }) {
  const [isEditing, setEditing] = useState(false);
  const [isAsking, setAsking] = useState(false);
  return (
    <div>
      <Button onPress={() => setEditing(true)}>edit</Button>
      <ModalOverlay isOpen={isAsking} onOpenChange={setAsking}>
        <Modal>
          <Dialog aria-label="Sure">
            <Button onPress={props.onDiscard}>discard</Button>
          </Dialog>
        </Modal>
      </ModalOverlay>
      <ModalOverlay isOpen={isEditing} onOpenChange={setEditing}>
        <Modal>
          <Dialog aria-label="Edit">
            <Button onPress={() => setAsking(true)}>close</Button>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </div>
  );
}

describe("overlays of one layer", () => {
  it("puts the one opened last on top, wherever it is written", async () => {
    let discarded = 0;
    const view = await render(<App onDiscard={() => (discarded += 1)} />);
    await view.user.keyboard("{Tab}{Enter}");
    await view.user.keyboard("{Enter}");
    expect(view.frame()).toContain("discard");
    await view.user.keyboard("{Enter}");
    expect(discarded).toBe(1);
    await view.unmount();
  });
});
