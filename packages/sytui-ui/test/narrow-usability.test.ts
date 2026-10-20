import { describe, expect, it } from "vitest";

import type { AccessibilityNode, SceneSnapshot } from "@sytui/spec";
import type { UIElement } from "@sytui/jsx";
import {
  AppShell,
  Button,
  DataGrid,
  Dialog,
  Form,
  FormField,
  Input,
  Panel,
  StatusBar,
  Text,
} from "../src/index.ts";
import { renderNative, requireRender, type NativeRendered } from "./helpers.ts";

const VIEWPORT = { columns: 20, rows: 12 } as const;

const JOURNEY = [
  {
    name: "shell",
    visible: ["workspace", "home", "open project", "ready", "Enter: open"],
    semantics: [
      ["application", "workspace"],
      ["application", "navigation"],
      ["region", "main content"],
    ],
    action: ["open project", "project.open"],
    legend: "Enter: open",
    status: "ready",
  },
  {
    name: "input error",
    visible: ["Profile", "Email", "bad", "Email required", "Enter: focus"],
    semantics: [
      ["form", "Profile"],
      ["textbox", "Email"],
      ["status", "Email error"],
    ],
    action: ["Email", "input.focus"],
    legend: "Enter: focus",
    status: "error",
  },
  {
    name: "modal",
    visible: ["Delete file", "Cannot undo", "Remove now?", "Keep", "waiting", "Esc: close"],
    semantics: [
      ["dialog", "delete file"],
      ["heading", "delete file title"],
      ["region", "delete file description"],
    ],
    action: ["Keep", "dialog.close"],
    legend: "Esc: close",
    status: "waiting",
  },
  {
    name: "data view",
    visible: ["name: build", "state: ready", "ready", "Enter: select"],
    semantics: [
      ["grid", "jobs"],
      ["row", "row build"],
      ["cell", "name"],
      ["cell", "state"],
    ],
    action: ["row build", "data-grid.select"],
    legend: "Enter: select",
    status: "ready",
  },
] as const;

type JourneyName = (typeof JOURNEY)[number]["name"];

function journeyFixture(name: JourneyName): UIElement {
  const status = JOURNEY.find((step) => step.name === name);
  if (status === undefined) throw new Error(`missing journey step ${name}`);

  let content: UIElement;
  switch (name) {
    case "shell":
      content = Panel({
        label: "main content",
        children: [
          Text({ text: "workspace" }),
          Button({
            id: "open-project",
            label: "open project",
            commandId: "project.open",
            children: Text({ text: "open project" }),
          }),
        ],
      });
      break;
    case "input error":
      content = Form({
        label: "Profile",
        submitLabel: "Save profile",
        children: FormField({
          id: "email-field",
          label: "Email",
          error: "Email required",
          children: Input({ id: "email-input", label: "Email", value: "bad" }),
        }),
      });
      break;
    case "modal":
      content = Dialog({
        id: "delete-dialog",
        columns: VIEWPORT.columns,
        label: "delete file",
        title: Text({ text: "Delete file" }),
        description: "Cannot undo",
        closeLabel: "Keep",
        closeId: "keep-file",
        dismissible: true,
        children: Text({ text: "Remove now?" }),
      });
      break;
    case "data view":
      content = DataGrid({
        id: "jobs",
        label: "jobs",
        viewportColumns: VIEWPORT.columns,
        columns: [
          { id: "name", label: "name" },
          { id: "state", label: "state" },
        ],
        rows: [{ id: "build", cells: ["build", "ready"] }],
        activeId: "build",
      });
      break;
  }

  return AppShell({
    id: `narrow-${name.replaceAll(" ", "-")}`,
    columns: VIEWPORT.columns,
    rows: VIEWPORT.rows,
    label: "workspace",
    navbar: Text({ text: "home" }),
    legend: Text({
      text: status.legend,
      semantics: { role: "status", name: "shortcuts", value: status.legend },
    }),
    statusBar: StatusBar({
      id: "journey-status",
      columns: VIEWPORT.columns,
      compact: true,
      items: [
        {
          id: "state",
          label: "state",
          value: status.status,
          commandId: "status.refresh",
          required: true,
        },
      ],
    }),
    contentLabel: "main content",
    children: content,
  });
}

function renderJourney(name: JourneyName): NativeRendered {
  return requireRender(
    renderNative(journeyFixture(name), {
      actionPolicy: "allow-unmanaged",
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: VIEWPORT,
    }),
  );
}

function requiredAccessibilityNode(
  rendered: NativeRendered,
  role: string,
  name: string,
): AccessibilityNode {
  const node = rendered.accessibility.nodes.find(
    (candidate) => candidate.role === role && candidate.name === name,
  );
  if (node === undefined) throw new Error(`missing ${role} ${name}`);
  return node;
}

function requiredSceneNode(rendered: NativeRendered, role: string, name: string) {
  const node = rendered.scene.nodes.find(
    (candidate) => candidate.semantics?.role === role && candidate.semantics.name === name,
  );
  if (node === undefined) throw new Error(`missing scene ${role} ${name}`);
  return node;
}

function frameText(rendered: NativeRendered): string {
  return rendered.cellFrame.spans.map((span) => span.text).join("");
}

function expectVisibleText(rendered: NativeRendered, values: readonly string[]): void {
  const text = frameText(rendered);
  for (const value of values) expect(text, `missing visible text ${value}`).toContain(value);
}

function expectVisibleFocus(rendered: NativeRendered, node: SceneSnapshot["nodes"][number]): void {
  const accessible = requiredAccessibilityNode(
    rendered,
    node.semantics?.role ?? "",
    node.semantics?.name ?? "",
  );
  expect(accessible.name.trim().length).toBeGreaterThan(0);
  expect(accessible.bounds).not.toBeNull();
  expect(rendered.interaction.focusOrder).toContain(BigInt(node.id));
}

function requiredActionNode(
  rendered: NativeRendered,
  name: string,
  commandId: string,
): SceneSnapshot["nodes"][number] {
  const node = rendered.scene.nodes.find(
    (candidate) =>
      candidate.semantics?.name === name &&
      candidate.bindings.some((binding) => binding.commandId === commandId),
  );
  if (node === undefined) throw new Error(`missing journey action ${commandId}`);
  return node;
}

describe("@sytui/ui narrow visible and semantic journey", () => {
  it.each(JOURNEY)("keeps the $name journey understandable at 20 columns", (step) => {
    const rendered = renderJourney(step.name);
    expect(step.semantics.length).toBeGreaterThan(0);
    expect(rendered.cellFrame).toMatchObject(VIEWPORT);
    expectVisibleText(rendered, step.visible);

    const application = requiredAccessibilityNode(rendered, "application", "workspace");
    expect(application.bounds).not.toBeNull();
    for (const [role, name] of step.semantics) {
      const node = requiredAccessibilityNode(rendered, role, name);
      expect(node.name.trim().length, `${role} label`).toBeGreaterThan(0);
      expect(node.bounds, `${role} ${name} visibility`).not.toBeNull();
    }

    const legend = requiredAccessibilityNode(rendered, "status", "shortcuts");
    expect(legend.name).toBe("shortcuts");
    expect(legend.bounds).not.toBeNull();

    const status = requiredAccessibilityNode(rendered, "button", "state");
    expect(status.value).toBe(step.status);
    expect(status.actions).toEqual(expect.arrayContaining(["activate", "focus"]));
    expect(status.bounds).not.toBeNull();
    const statusScene = requiredSceneNode(rendered, "button", "state");
    expect(statusScene.bindings).toContainEqual(
      expect.objectContaining({
        commandId: "status.refresh",
        keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    );
    expectVisibleFocus(rendered, statusScene);

    const [actionName, commandId] = step.action;
    const actionScene = requiredActionNode(rendered, actionName, commandId);
    const actionBinding = actionScene.bindings.find((binding) => binding.commandId === commandId);
    expect(actionBinding?.keyboardRoutes.length).toBeGreaterThan(0);
    expect(actionBinding?.pointerRoutes.length).toBeGreaterThan(0);
    expectVisibleFocus(rendered, actionScene);
  });

  it("keeps an input error explicit and assertive", () => {
    const rendered = renderJourney("input error");
    expect(requiredAccessibilityNode(rendered, "status", "Email error")).toMatchObject({
      value: "Email required",
    });
    expect(requiredSceneNode(rendered, "status", "Email error").semantics).toMatchObject({
      live: "assertive",
      value: "Email required",
    });
  });

  it("keeps modal dismissal available from keyboard and pointer input", () => {
    const rendered = renderJourney("modal");
    const dialog = requiredSceneNode(rendered, "dialog", "delete file");
    expect(dialog.bindings).toContainEqual(
      expect.objectContaining({
        commandId: "dialog.close",
        keyboardRoutes: [{ keys: ["Escape"] }],
        pointerRoutes: [{ gesture: "context", button: "secondary" }],
      }),
    );
  });
});
