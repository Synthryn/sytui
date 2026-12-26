import { createElement as h, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Switch } from "../../src/components/switch/index.ts";
import doc from "../../../../showcase/src/docs/switch/switch.doc.tsx";
import { getFocused } from "../../src/direct-focus.ts";
import { defineLeafCells } from "./matrix.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

/** Adjacent texts of a row paint as one span ("○─ Wi-Fi"), so a label is found by substring. */
const at = (view: Mounted, text: string) => view.getByText(text, { exact: false });
const node = (view: Mounted, name: string) =>
  view.accessibility().nodes.find((entry) => entry.role === "switch" && entry.name === name);

function Controlled() {
  const [on, setOn] = useState(false);
  return h(Switch, { isSelected: on, onChange: setOn }, "Cycle");
}

describe("Switch", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/switch/switch.doc.tsx", import.meta.url)
      .pathname,
    element: h(
      Switch,
      { className: (values) => `${values.defaultClassName} text-primary` },
      "Wi-Fi",
    ),
    text: "Wi-Fi",
    themeLabel: "Wi-Fi",
    token: "primary",
    long: h(Switch, null, "x".repeat(1000)),
  });

  afterEach(unmountAll);

  it("publishes a switch named by its label, never by the glyph", async () => {
    const view = await mount(h(Switch, null, "Wi-Fi"));
    view.getByRole("switch", { name: "Wi-Fi" });
    expect(node(view, "Wi-Fi")?.state).toMatchObject({ checked: false, disabled: false });
  });

  it("flips on Space and on click, and Enter does nothing", async () => {
    const changes: boolean[] = [];
    const view = await mount(h(Switch, { onChange: (on) => changes.push(on) }, "Wi-Fi"));
    await view.user.keyboard("{Enter}");
    expect(changes).toEqual([]);
    await view.user.keyboard("{Space}");
    expect(changes).toEqual([true]);
    expect(node(view, "Wi-Fi")?.state.checked).toBe(true);
    await view.user.press(at(view, "Wi-Fi"));
    expect(changes).toEqual([true, false]);
  });

  it("draws the track from the state, with an ASCII fallback", async () => {
    const view = await mount(h(Switch, { glyphs: "ascii" }, "Wi-Fi"));
    expect(view.frame()).toContain("(o-)");
    await view.user.keyboard("{Space}");
    expect(view.frame()).toContain("(-o)");
  });

  it("is controlled by isSelected and asks for changes through onChange", async () => {
    const changes: boolean[] = [];
    const view = await mount(
      h(Switch, { isSelected: true, onChange: (on) => changes.push(on) }, "Wi-Fi"),
    );
    await view.user.press(at(view, "Wi-Fi"));
    expect(changes).toEqual([false]);
    expect(node(view, "Wi-Fi")?.state.checked).toBe(true);
  });

  it("starts from defaultSelected", async () => {
    const view = await mount(h(Switch, { defaultSelected: true }, "Wi-Fi"));
    expect(node(view, "Wi-Fi")?.state.checked).toBe(true);
  });

  it("shows focus-visible for the keyboard only and reports hover", async () => {
    const log: string[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h("view", { focusable: true }, h("text", null, "Lead")),
        h(Switch, {
          className: (values) => (
            log.push(`${values.isFocused}/${values.isFocusVisible}/${values.isHovered}`),
            ""
          ),
          children: "Wi-Fi",
        }),
      ),
    );
    await view.user.keyboard("{Tab}{Tab}");
    expect(log.at(-1)).toBe("true/true/false");
    await view.user.keyboard("{Tab}");
    expect(log.at(-1)).toBe("false/false/false");
    await view.user.press(at(view, "Wi-Fi"));
    expect(log.at(-1)).toBe("true/false/true");
  });

  it("disabled: skipped by Tab, ignores presses, published disabled", async () => {
    const changes: boolean[] = [];
    const view = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Switch, { isDisabled: true, onChange: (on) => changes.push(on) }, "Off"),
        h(Switch, { id: "on" }, "On"),
      ),
    );
    await view.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("on");
    await view.user.press(at(view, "Off"));
    expect(changes).toEqual([]);
    expect(node(view, "Off")?.state.disabled).toBe(true);
  });

  it("read only: focusable but never changes", async () => {
    const changes: boolean[] = [];
    const view = await mount(
      h(Switch, { id: "ro", isReadOnly: true, onChange: (on) => changes.push(on) }, "Fixed"),
    );
    expect(getFocused()?.id).toBe("ro");
    await view.user.keyboard("{Space}");
    await view.user.press(at(view, "Fixed"));
    expect(changes).toEqual([]);
    expect(node(view, "Fixed")?.state.checked).toBe(false);
  });

  it("takes className, style and children as functions of the render values", async () => {
    const view = await mount(
      h(Switch, {
        className: (values) => `text-primary ${values.isSelected}`,
        style: () => ({}),
        "aria-label": "Custom",
        children: (values) => h("text", null, `state-${values.isSelected}`),
      }),
    );
    expect(at(view, "state-false").text).toContain("state-false");
    expect(view.getByRole("switch", { name: "Custom" })).toMatchObject({
      role: "switch",
      name: "Custom",
    });
    await view.user.press(at(view, "state-false"));
    at(view, "state-true");
  });

  it("ends 200 rapid Space presses on the right state", async () => {
    const changes: boolean[] = [];
    const view = await mount(h(Switch, { onChange: (on) => changes.push(on) }, "Rapid"));
    // Back-to-back spaces would reach the terminal as one text chunk, so send them one by one.
    for (let index = 0; index < 200; index += 1) await view.user.keyboard("{Space}");
    expect(changes).toHaveLength(200);
    expect(node(view, "Rapid")?.state.checked).toBe(false);
  });

  it("mounts and unmounts 100 times with a controlled parent", async () => {
    const alternate = [null, h(Controlled)];
    const view = await mount(h("view", null, h(Controlled)));
    for (let index = 0; index < 100; index += 1) {
      await view.rerender(h("view", null, alternate[index % 2]));
    }
    await view.rerender(h("view", null, h(Controlled)));
    expect(node(view, "Cycle")).toMatchObject({ role: "switch", name: "Cycle" });
  });
});
