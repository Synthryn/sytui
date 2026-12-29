import { createElement as h, createRef, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Modal } from "../../src/components/modal/index.ts";
import { DialogTrigger, Popover } from "../../src/components/popover/index.ts";
import { Sheet } from "../../src/components/sheet/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { mount, unmountAll } from "./support.ts";

type Kind = "Modal" | "Sheet" | "Popover";

const other = createRef<DirectHandle>();

/** An overlay whose `initialFocus`, where it has one, names another control than the `autoFocus` one. */
function Overlay(props: { kind: Kind; isOpen: boolean }): ReactElement {
  const body: ReactNode[] = [
    h(Button, { key: "first" }, "first"),
    h(Button, { key: "other", id: "other", ref: other }, "other"),
    h("button", { key: "auto", id: "auto", autoFocus: true }, "auto"),
  ];
  const shown = props.isOpen ? { defaultOpen: true } : {};
  const content = {
    Modal: h(Modal, { initialFocus: other }, ...body),
    Sheet: h(Sheet, { initialFocus: other }, ...body),
    Popover: h(Popover, null, ...body),
  }[props.kind];
  return h(DialogTrigger, shown, h(Button, { id: "trigger" }, "open"), content);
}

describe.each<Kind>(["Modal", "Sheet", "Popover"])("autoFocus on an element of a %s", (kind) => {
  afterEach(unmountAll);

  it("wins when the overlay is open at mount", async () => {
    await mount(h(Overlay, { kind, isOpen: true }));
    expect(getFocused()?.id).toBe("auto");
  });

  it("wins when the overlay opens later", async () => {
    const view = await mount(h(Overlay, { kind, isOpen: false }));
    await view.user.press(view.getByText("open"));
    expect(getFocused()?.id).toBe("auto");
  });
});
