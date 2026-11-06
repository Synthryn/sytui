import { describe, expect, it } from "vitest";

import { DialogController } from "@sytui/controllers";
import { createComponentTestRenderer } from "@sytui/testing";
import { Button, createActionRegistry, Dialog, Stack, Text } from "../src/index.ts";
import {
  descendants,
  getElementByRole,
  getElementByText,
  nodeForCommand,
  isBackdrop,
  projectUi,
  queryElements,
  sceneNodeByRole,
  textOf,
} from "./helpers.ts";

describe("@sytui/ui Dialog", () => {
  it("exposes title, description, content, and close parts with caller part styles", () => {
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
        backdrop: { className: "dim" },
      },
      children: Text({ text: "Proceed?" }),
    });

    // Dialog recipe first, then the caller's part class so it wins the cascade.
    expect(dialog.props.className).toMatch(/^col .*bg-raised .*rounded-xl .* border-danger$/u);
    expect(dialog).toMatchObject({
      kind: "overlay",
      props: {
        layer: "modal",
        semantics: {
          role: "dialog",
          name: "dialog",
          description: "This cannot be undone.",
          relationships: ["open"],
        },
      },
    });
    expect(dialog.props.bindings).toEqual([
      expect.objectContaining({
        commandId: "dialog.close",
        keyboardRoutes: [{ keys: ["Escape"] }],
        pointerRoutes: [],
      }),
    ]);

    const title = getElementByRole(dialog, "heading", "dialog title");
    expect(title.props.className).toBe("fg-accent");
    expect(textOf(title)).toBe("Delete file");
    const description = getElementByRole(dialog, "region", "dialog description");
    expect(description.props.className).toBe("fg-muted");
    expect(textOf(description)).toBe("This cannot be undone.");
    const content = getElementByText(dialog, "Proceed?");
    expect(content.props.className).toBe("p-1");

    const close = getElementByRole(dialog, "button", "Keep file");
    expect(close.props).toMatchObject({ id: "close", bindings: [{ commandId: "dialog.close" }] });
    expect(close.props.className).toContain("bg-danger");
    expect(queryElements(dialog, isBackdrop).map((backdrop) => backdrop.props.className)).toEqual([
      "dim",
    ]);

    const readingOrder = descendants(dialog).filter((element) =>
      [title, description, content, close].includes(element),
    );
    expect(readingOrder).toEqual([title, description, content, close]);
  });

  it("routes Escape and the close part to one command while outside clicks stay inert", async () => {
    const scene = projectUi(
      Stack({
        children: [
          Button({ id: "open", label: "Open", commandId: "dialog.open" }),
          Dialog({
            label: "Delete file",
            closeLabel: "Keep file",
            invokerId: "open",
            closeOnEscape: true,
            closeOnOutsideClick: false,
            children: Text({ text: "Proceed?" }),
          }),
        ],
      }),
    );
    const opener = sceneNodeByRole(scene, "button", "Open");
    const dialog = sceneNodeByRole(scene, "dialog", "Delete file");
    const close = sceneNodeByRole(scene, "button", "Keep file");
    expect(dialog.semantics?.relationships).toEqual([opener.id]);

    const closed: string[] = [];
    const registry = createActionRegistry();
    expect(
      registry.register("dialog.close", (context) => {
        closed.push(`${context.nodeId}:${context.inputRoute}`);
      }),
    ).toMatchObject({ ok: true });

    await expect(
      registry.dispatch(scene, dialog.id, { kind: "keyboard", key: "Escape" }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "dialog.close" } });
    await expect(
      registry.dispatch(scene, dialog.id, {
        kind: "pointer",
        gesture: "context",
        button: "secondary",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-not-found" } });
    await expect(
      registry.dispatch(scene, close.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "dialog.close" } });
    expect(closed).toEqual([`${dialog.id}:keyboard`, `${close.id}:pointer`]);
  });

  it("keeps a visible close part when root bindings are caller-owned", () => {
    const dialog = Dialog({
      bindings: [{ commandId: "dialog.custom", keyboardRoutes: [{ keys: ["F2"] }] }],
      dismissible: true,
      closeLabel: "Close dialog",
      children: Text({ text: "content" }),
    });

    expect(dialog.props.bindings).toEqual([
      expect.objectContaining({ commandId: "dialog.custom", keyboardRoutes: [{ keys: ["F2"] }] }),
    ]);
    expect(getElementByRole(dialog, "button", "Close dialog").props).toMatchObject({
      label: "Close dialog",
      bindings: [{ commandId: "dialog.close" }],
    });

    const styled = Dialog({
      bindings: [],
      partStyles: { close: { className: "bg-danger" } },
      children: Text({ text: "content" }),
    });
    expect(styled.props.bindings).toEqual([]);
    expect(getElementByRole(styled, "button", "close dialog").props.className).toContain(
      "bg-danger",
    );
  });

  it("uses a non-modal layer without a modal backdrop", () => {
    const dialog = Dialog({
      modal: false,
      open: true,
      children: Text({ text: "popover content" }),
    });

    expect(dialog).toMatchObject({ kind: "overlay", props: { layer: "popover" } });
    expect(textOf(dialog)).toBe("popover content");
    expect(queryElements(dialog, isBackdrop)).toEqual([]);
  });

  it("follows controller open state and renders an inert empty view once closed", () => {
    const controller = new DialogController({ focusableIds: ["close"] });
    expect(controller.open()).toMatchObject({ ok: true });
    const open = Dialog({
      controller,
      children: Text({ text: "visible" }),
    });
    expect(open).toMatchObject({ kind: "overlay", props: { layer: "modal" } });
    expect(textOf(open)).toBe("visible");
    expect(queryElements(open, isBackdrop)).toHaveLength(1);
    expect(sceneNodeByRole(projectUi(open), "dialog", "dialog").props.kind).toBe("overlay");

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

  it("targets the close button, not its label, when the centre of Close is clicked", async () => {
    const renderer = createComponentTestRenderer(
      Dialog({
        label: "Models",
        closeLabel: "Close",
        closeCommandId: "models.close",
        children: Text({ text: "Body" }),
      }),
      { actions: { "models.close": () => undefined }, viewport: { columns: 40, rows: 12 } },
    );
    try {
      const close = nodeForCommand(renderer.scene, "models.close");
      const region = renderer.output.interaction.hitRegions.find(
        (candidate) => candidate.targetId === BigInt(close.id),
      );
      if (region === undefined) throw new Error("Close has no hit region");
      const result = await renderer.user.click(
        region.rect.column + Math.floor(region.rect.width / 2),
        region.rect.row + Math.floor(region.rect.height / 2),
      );
      if (!result.ok) throw new Error("click was not handled");
      expect(String(result.value.targetId)).toBe(close.id);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});
