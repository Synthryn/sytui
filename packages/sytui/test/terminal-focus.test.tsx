import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, useState } from "react";
import { NativeMotionWake } from "../src/native-motion-wake.ts";
import { useFocusRequest } from "../src/index.ts";
import { useFocusRing } from "../src/components/shared/focus.ts";
import { TerminalFocus } from "../src/runtime/terminal-focus.ts";
import { detectEnvironment } from "../src/terminal-services/environment.ts";
import { nativeNotify } from "../src/terminal-services/notify.ts";
import { render } from "../src/testing.ts";

describe("terminal window focus", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("holds a notification back only while the terminal reports the focus", async () => {
    const focus = new TerminalFocus();
    const notify = nativeNotify(
      { session: { writeTerminalSequence: () => Promise.resolve() } },
      () => detectEnvironment({ environment: { KITTY_WINDOW_ID: "1" } }),
      focus,
    );
    // No report yet: a terminal without focus reports must still notify.
    expect(await notify({ title: "a" })).toMatchObject({ emitted: true });
    focus.report(true);
    expect(await notify({ title: "b" })).toMatchObject({ emitted: false, reason: "focused" });
    expect(await notify({ title: "c", always: true })).toMatchObject({ emitted: true });
    focus.report(false);
    expect(await notify({ title: "d" })).toMatchObject({ emitted: true });
  });

  it("slows motion in a window without the focus and resumes at once", () => {
    vi.useFakeTimers();
    const focus = new TerminalFocus();
    const wake = vi.fn<() => void>();
    const motion = new NativeMotionWake(
      () => true,
      wake,
      () => false,
      () => focus,
    );
    focus.report(false);
    motion.schedule({ motionWakeDelayMicros: "16000" });
    vi.advanceTimersByTime(200);
    expect(wake).not.toHaveBeenCalled();
    focus.report(true);
    vi.advanceTimersByTime(5);
    expect(wake).toHaveBeenCalledTimes(1);
  });
});

describe("useFocusRequest", () => {
  it("moves focus to the element with that id, mounted now or by the next frame", async () => {
    const controls: { request?: (target: string) => void; showLate?: () => void } = {};
    function App() {
      const request = useFocusRequest();
      const [late, setLate] = useState<readonly string[]>([]);
      controls.request = request;
      controls.showLate = () => {
        setLate(["late"]);
        request("late");
      };
      const [focused, setFocused] = useState("none");
      const target = (id: string) =>
        createElement("button", { id, key: id, onFocus: () => setFocused(id) }, id);
      return createElement(
        "div",
        { className: "flex flex-col" },
        target("one"),
        target("two"),
        ...late.map(target),
        createElement("div", null, `focus ${focused}`),
      );
    }
    const app = await render(createElement(App));
    controls.request?.("two");
    await app.findByText("focus two");
    expect(app.frame()).toContain("focus two");
    controls.showLate?.();
    await app.findByText("focus late");
    expect(app.frame()).toContain("focus late");
    await app.unmount();
  });
});

describe("keys after a click", () => {
  it("tells the focused element to show its focus ring", async () => {
    const app = await render(
      createElement(function Ring() {
        const ring = useFocusRing();
        return createElement(
          "button",
          { ...ring.focusProps, id: "go" },
          `visible ${ring.isFocusVisible}`,
        );
      }),
    );
    await app.user.press(app.getByText("visible false"));
    await app.findByText("visible false");
    expect(app.frame()).toContain("visible false");
    await app.user.keyboard("a");
    await app.findByText("visible true");
    expect(app.frame()).toContain("visible true");
    await app.unmount();
  });
});
