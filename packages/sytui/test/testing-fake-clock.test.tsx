import { createElement as h, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../src/components/button/index.ts";
import { Dialog } from "../src/components/dialog/index.ts";
import { Modal, ModalOverlay } from "../src/components/modal/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

const FAKE_TIMEOUTS: Parameters<typeof vi.useFakeTimers>[0] = {
  toFake: ["setTimeout", "clearTimeout"],
};
const EXIT_MS = 300;

let view: RenderResult | undefined;

function Counter() {
  const [count, setCount] = useState(0);
  return h(Button, { onPress: () => setCount((value) => value + 1) }, `Pressed ${count}`);
}

function leaving(isOpen: boolean) {
  return h(
    ModalOverlay,
    { isOpen, exitDuration: EXIT_MS },
    h(Modal, null, h(Dialog, { "aria-label": "Note" }, "Leaving body")),
  );
}

describe("render under fake setTimeout", () => {
  afterEach(async () => {
    // Real timers first, so teardown never depends on which clock the test left installed.
    vi.useRealTimers();
    await view?.unmount();
    view = undefined;
  });

  it("mounts, updates and unmounts without advancing the fake clock", async () => {
    vi.useFakeTimers(FAKE_TIMEOUTS);
    view = await render(h(Counter));
    await view.user.press(view.getByRole("button", { name: "Pressed 0" }));
    expect(view.frame()).toContain("Pressed 1");
    await view.unmount();
    view = undefined;
  });

  it("leaves component timers on the fake clock", async () => {
    vi.useFakeTimers(FAKE_TIMEOUTS);
    view = await render(leaving(true), { columns: 40, rows: 12 });
    await view.rerender(leaving(false));
    expect(view.frame()).toContain("Leaving body");
    await view.rerender(leaving(false));
    expect(view.frame()).toContain("Leaving body");
    vi.advanceTimersByTime(EXIT_MS);
    await view.rerender(leaving(false));
    expect(view.frame()).not.toContain("Leaving body");
  });
});

describe("user.advanceTime", () => {
  afterEach(async () => {
    await view?.unmount();
    view = undefined;
  });

  it("runs the component timers that fall due, without waiting for them", async () => {
    // Longer than the test may take on the real clock.
    const exit = 600_000;
    const scene = (isOpen: boolean) =>
      h(
        ModalOverlay,
        { isOpen, exitDuration: exit },
        h(Modal, null, h(Dialog, { "aria-label": "Note" }, "Leaving body")),
      );
    view = await render(scene(true), { columns: 40, rows: 12 });
    await view.rerender(scene(false));
    await view.user.advanceTime(exit / 2);
    expect(view.frame()).toContain("Leaving body");
    await view.user.advanceTime(exit / 2);
    expect(view.frame()).not.toContain("Leaving body");
  });
});
