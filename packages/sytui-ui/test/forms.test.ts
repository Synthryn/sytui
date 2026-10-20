import {
  childAt,
  dispatchPair,
  nodeForCommand,
  projectUi,
  renderNative,
  requireRender,
  type NativeRendered,
} from "./helpers.ts";
import { describe, expect, it } from "vitest";

import { TextInputController } from "@sytui/controllers";
import { inputControllerMetadataFor, type UIElement } from "@sytui/jsx";
import { createActionRegistry, Input, Stack, Text } from "../src/index.ts";
import { Form, FormField } from "../src/forms.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;

function renderAt(element: UIElement, columns: number): NativeRendered {
  return requireRender(
    renderNative(element, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns, rows: 16 },
    }),
  );
}

function clippedRect(placement: NativeRendered["result"]["layout"]["placements"][number]) {
  return placement.clippedRect ?? { x: 0, y: 0, width: 0, height: 0 };
}

function stringId(element: UIElement): string {
  const id = element.props.id;
  if (typeof id !== "string") throw new Error("expected a generated string id");
  return id;
}

describe("@sytui/ui forms", () => {
  it("retains input controller metadata through FormField control clones", () => {
    const controller = new TextInputController();
    const input = Input({ label: "Name", controller });
    const field = FormField({ label: "Name", children: input });
    const enhancedInput = childAt(field, 1);

    expect(enhancedInput.kind).toBe("input");
    expect(enhancedInput).not.toBe(input);
    expect(inputControllerMetadataFor(input)?.controller).toBe(controller);
    expect(inputControllerMetadataFor(enhancedInput)?.controller).toBe(controller);
  });

  it("keeps labels, help, errors, and disabled state semantic", () => {
    const field = FormField({
      label: "Email",
      description: "Use your work address",
      error: "Enter a valid address",
      invalid: true,
      disabled: true,
      children: Input({ label: "Email", disabled: true }),
    });

    expect(field.props).toMatchObject({
      label: "Email",
      semantics: {
        role: "region",
        name: "Email",
        description: "Use your work address; error: Enter a valid address",
        state: { disabled: true },
      },
      style: {
        interaction: { disabled: true, focusable: false },
      },
    });
    expect(childAt(field, 0).props).toMatchObject({ text: "Email" });
    expect(childAt(field, 1).props).toMatchObject({ text: "Use your work address" });
    expect(childAt(field, 3).props).toMatchObject({
      text: "Enter a valid address",
      semantics: {
        role: "status",
        name: "Email error",
        value: "Enter a valid address",
        live: "assertive",
      },
    });
  });

  it("provides equal keyboard and pointer submit routes", async () => {
    const form = Form({
      label: "Profile",
      submitLabel: "Save profile",
      submitCommandId: "profile.save",
      children: FormField({ label: "Name", children: Input({ label: "Name" }) }),
    });
    const submit = form.children.find((child) => child.props.bindings !== undefined);
    expect(form.props).toMatchObject({ semantics: { role: "form", name: "Profile" } });
    expect(submit?.props).toMatchObject({
      semantics: { role: "button", name: "Save profile" },
      bindings: [
        {
          commandId: "profile.save",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });

    const scene = projectUi(form);
    const registry = createActionRegistry();
    expect(registry.register("profile.save", () => undefined)).toMatchObject({ ok: true });
    await dispatchPair(registry, scene, "profile.save", "Enter", "activate", "primary");
    expect(nodeForCommand(scene, "profile.save").semantics).toMatchObject({
      role: "button",
      name: "Save profile",
    });
  });

  it("fails closed for disabled submit and supports caller-owned custom submit content", () => {
    const disabled = Form({
      disabled: true,
      submitCommandId: "settings.save",
      children: Text({ text: "settings" }),
    });
    expect(disabled.children.at(-1)?.props).toMatchObject({
      style: { interaction: { disabled: true } },
      bindings: [{ commandId: "settings.save", disabled: true }],
    });

    const custom = Form({
      submit: Text({ text: "custom action" }),
      children: Text({ text: "content" }),
    });
    expect(custom.children.at(-1)?.props).toMatchObject({ text: "custom action" });
  });

  it("associates every control with label, help, and validation status", () => {
    const field = FormField({
      id: "profile-name",
      label: "Name",
      required: true,
      description: "Shown publicly",
      help: "Use your preferred name",
      pending: "Checking availability",
      success: "Name is available",
      warning: "This name is unusual",
      error: "Name is required",
      children: [Input({ label: "Name" }), Text({ text: "secondary control" })],
    });

    expect(field.props).toMatchObject({
      id: "profile-name",
      semantics: {
        role: "region",
        relationships: [
          "profile-name:label",
          "profile-name:description",
          "profile-name:help",
          "profile-name:pending",
          "profile-name:success",
          "profile-name:warning",
          "profile-name:error",
          "profile-name:control-0",
          "profile-name:control-1",
        ],
      },
    });
    expect(field.children.map((child) => child.props.id)).toEqual([
      "profile-name:label",
      "profile-name:description",
      "profile-name:help",
      "profile-name:control-0",
      "profile-name:control-1",
      "profile-name:pending",
      "profile-name:success",
      "profile-name:warning",
      "profile-name:error",
    ]);
    expect(field.children[3]?.props).toMatchObject({
      semantics: {
        relationships: [
          "profile-name",
          "profile-name:label",
          "profile-name:description",
          "profile-name:help",
          "profile-name:pending",
          "profile-name:success",
          "profile-name:warning",
          "profile-name:error",
        ],
      },
    });
    expect(field.children[5]?.props).toMatchObject({
      text: "Checking availability",
      semantics: { role: "status", live: "polite" },
    });
    expect(field.children[8]?.props).toMatchObject({
      text: "Name is required",
      semantics: { role: "status", live: "assertive" },
    });

    projectUi(field);
  });

  it("keeps focus and caller part styles while disabling all controls", () => {
    const field = FormField({
      id: "settings",
      label: "Settings",
      disabled: true,
      partStyles: {
        root: { className: "p-2", style: { layout: { gap: 2 } } },
        label: { className: "bold" },
        control: { className: "border-focus" },
        error: { className: "underline" },
      },
      children: [Input({ label: "One" }), Input({ label: "Two" })],
    });

    expect(field.props).toMatchObject({
      className: "p-2",
      style: {
        layout: { direction: "column", gap: 2 },
        interaction: { disabled: true, focusable: false },
      },
    });
    expect(field.children[0]?.props.className).toBe("bold");
    expect(field.children[1]?.props.className).toContain("border-focus");
    expect(field.children[1]?.props.style).toMatchObject({
      interaction: { disabled: true, focusable: false },
    });
    expect(field.children[1]?.props.semantics).toMatchObject({ state: { disabled: true } });
  });

  it("preserves a caller-forced one-cell layout", () => {
    const field = FormField({
      id: "tiny",
      label: "Very long field label",
      style: { layout: { width: { kind: "cells", value: 1 } } },
      children: Input({ label: "Very long field label", value: "value" }),
    });

    expect(field.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 1 }, overflow: "clip" },
    });
  });

  it("scopes omitted-id fields from stable control identities without collisions", () => {
    const first = FormField({
      label: "Name",
      help: "Shown publicly",
      error: "Name is required",
      pending: true,
      children: [
        Input({ id: "first-name", label: "Name" }),
        Input({ id: "alias", label: "Alias" }),
      ],
    });
    const second = FormField({
      label: "Name",
      help: "Shown publicly",
      error: "Alias is required",
      children: [
        Input({ id: "last-name", label: "Name" }),
        Input({ id: "nickname", label: "Alias" }),
      ],
    });

    const firstId = stringId(first);
    const secondId = stringId(second);
    expect(firstId).not.toBe(secondId);
    expect(first.props.semantics).toMatchObject({
      relationships: [
        `${firstId}:label`,
        `${firstId}:help`,
        `${firstId}:pending`,
        `${firstId}:error`,
        "first-name",
        "alias",
      ],
    });
    expect(first.children[2]?.props.semantics).toMatchObject({
      relationships: [
        firstId,
        `${firstId}:label`,
        `${firstId}:help`,
        `${firstId}:pending`,
        `${firstId}:error`,
      ],
    });
    projectUi(Stack({ children: [first, second] }));
  });

  it("keeps controls inert when a control part style requests focus", () => {
    const field = FormField({
      label: "Name",
      disabled: true,
      partStyles: {
        control: { style: { interaction: { disabled: false, focusable: true } } },
      },
      children: Input({ label: "Name" }),
    });

    expect(field.children[1]?.props.style).toMatchObject({
      interaction: { disabled: true, focusable: false },
    });
  });

  it.each(VIEWPORTS)("keeps form layout bounded at %i columns", (columns) => {
    const form = Form({
      label: "Account settings",
      description: "Update your account",
      children: [
        FormField({ label: "Name", children: Input({ label: "Name", value: "a long value" }) }),
        FormField({
          label: "Description",
          children: Input({ label: "Description", value: "another long value" }),
        }),
      ],
    });
    const rendered = renderAt(form, columns);
    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.rows).toBe(16);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 16);
    expect(rendered.result.layout.placements.length).toBeGreaterThan(0);
    for (const placement of rendered.result.layout.placements) {
      const rect = clippedRect(placement);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(columns);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.y + rect.height).toBeLessThanOrEqual(16);
    }
  });
});
