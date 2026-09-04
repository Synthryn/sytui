import { describe, expect, it } from "vitest";

import { DialogController } from "@sytui/controllers";
import { Dialog, Text, type UIElement } from "../src/index.ts";
import { projectUi } from "./helpers.ts";

function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing child ${index}`);
  return child;
}

describe("@sytui/ui Dialog", () => {
  it("renders named parts, close routes, and invoker relationships", () => {
    const dialog = Dialog({
      id: "dialog",
      title: "Delete file",
      description: "This cannot be undone.",
      closeLabel: "Keep file",
      closeId: "close",
      invokerId: "open",
      closeOnEscape: true,
      closeOnOutsideClick: false,
      partStyles: {
        overlay: { className: "border-danger" },
        content: { className: "p-1" },
        title: { className: "fg-accent" },
        description: { className: "fg-muted" },
        close: { className: "bg-danger" },
      },
      children: Text({ text: "Proceed?" }),
    });

    expect(dialog).toMatchObject({
      kind: "overlay",
      props: {
        layer: "modal",
        className: "bg-surface border-danger",
        semantics: {
          role: "dialog",
          relationships: ["open"],
        },
        bindings: [{ commandId: "dialog.close", keyboardRoutes: [{ keys: ["Escape"] }] }],
      },
    });
    expect(childAt(dialog, 0)).toMatchObject({
      props: { className: "fg-accent", semantics: { role: "heading", name: "dialog title" } },
    });
    expect(childAt(dialog, 1)).toMatchObject({
      props: { className: "fg-muted", semantics: { role: "region", name: "dialog description" } },
    });
    expect(childAt(dialog, 2).props.className).toBe("p-1");
    expect(childAt(dialog, 3)).toMatchObject({
      props: {
        id: "close",
        bindings: [{ commandId: "dialog.close" }],
      },
    });
    expect(childAt(dialog, 3).props.className).toContain("bg-danger");
    expect(childAt(dialog, 4)).toMatchObject({ props: { stacking: "backdrop" } });
  });

  it("keeps a visible close part when root bindings are caller-owned", () => {
    const dialog = Dialog({
      bindings: [{ commandId: "dialog.custom", keyboardRoutes: [{ keys: ["F2"] }] }],
      dismissible: true,
      closeLabel: "Close dialog",
      children: Text({ text: "content" }),
    });

    expect(dialog.props.bindings).toMatchObject([{ commandId: "dialog.custom" }]);
    expect(dialog.children[1]).toMatchObject({
      props: {
        label: "Close dialog",
        bindings: [{ commandId: "dialog.close" }],
      },
    });

    const styled = Dialog({
      bindings: [],
      partStyles: { close: { className: "bg-danger" } },
      children: Text({ text: "content" }),
    });
    expect(styled.children[1]).toMatchObject({
      props: { label: "close dialog" },
    });
  });

  it("uses a non-modal layer without a modal backdrop", () => {
    const dialog = Dialog({
      modal: false,
      open: true,
      children: Text({ text: "popover content" }),
    });

    expect(dialog).toMatchObject({ kind: "overlay", props: { layer: "popover" } });
    expect(dialog.children).toHaveLength(1);
  });

  it("keeps controlled close state inert and preserves cell content", () => {
    const controller = new DialogController({ focusableIds: ["close"] });
    expect(controller.open()).toMatchObject({ ok: true });
    const open = Dialog({
      controller,
      children: Text({ text: "visible" }),
    });
    expect(projectUi(open).nodes.some((node) => node.props.kind === "overlay")).toBe(true);
    expect(open.children).toHaveLength(2);
    expect(open.children.at(-1)).toMatchObject({ kind: "view" });
    expect(controller.close()).toMatchObject({ ok: true, value: { open: false } });
    expect(Dialog({ controller, children: Text({ text: "hidden" }) })).toMatchObject({
      kind: "view",
      children: [],
      props: {
        style: {
          interaction: { disabled: true, focusable: false, pointerEvents: "none" },
        },
      },
    });
  });
});
