import { createElement as h, createRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { Dialog } from "../../src/components/dialog/index.ts";
import { Disclosure, DisclosurePanel } from "../../src/components/disclosure/index.ts";
import { DialogTrigger, Popover } from "../../src/components/popover/index.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { mount, unmountAll } from "./support.ts";

describe("context at an overlay boundary", () => {
  afterEach(unmountAll);

  it("does not hand the opener's field to an input in the popover", async () => {
    const view = await mount(
      h(
        TextField,
        { "aria-label": "Outer", defaultValue: "outer value" },
        h(Input, null),
        h(
          DialogTrigger,
          { defaultOpen: true },
          h(Button, null, "Open"),
          h(
            Popover,
            null,
            h(Dialog, { "aria-label": "Form" }, h(Input, { "aria-label": "Inner" })),
          ),
        ),
      ),
      { columns: 40, rows: 14 },
    );
    const inner = view.accessibility().nodes.find((node) => node.name === "Inner");
    expect(inner?.value).not.toBe("outer value");
  });

  it("lets an author's class override the class a parent hands down", async () => {
    const trigger = createRef<DirectHandle>();
    await mount(
      h(
        Disclosure,
        null,
        h(Button, { slot: "trigger", ref: trigger, className: "w-fit" }, "More"),
        h(DisclosurePanel, null, "body"),
      ),
      { columns: 40, rows: 8 },
    );
    expect(trigger.current?.getRect()?.width).toBeLessThan(40);
  });
});
