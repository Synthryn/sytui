import {
  bindingCommandIds,
  getElement,
  getElementByRole,
  getElementByText,
  nodeForCommand,
  projectUi,
  renderNative,
  requireRender,
  textOf,
  type NativeRendered,
} from "./helpers.ts";
import { describe, expect, it } from "vitest";

import { graphemeSegments, TextInputController } from "@sytui/controllers";
import { createActionRegistry, cx, type UIElement } from "@sytui/jsx";
import { createComponentTestRenderer } from "@sytui/testing";
import { Composer, Text, type ComposerTool, type ComposerStatus } from "../src/index.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;
const ROWS = 20;

function renderAt(element: UIElement, columns: number): NativeRendered {
  return requireRender(
    renderNative(element, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns, rows: ROWS },
    }),
  );
}

function requireText(value: unknown): string {
  expect(typeof value).toBe("string");
  return String(value);
}

function bounded(rendered: NativeRendered, columns: number): void {
  expect(rendered.cellFrame.columns).toBe(columns);
  expect(rendered.cellFrame.rows).toBe(ROWS);
  expect(rendered.cellFrame.cells).toHaveLength(columns * ROWS);
  for (const placement of rendered.result.layout.placements) {
    const clipped = placement.clippedRect ?? { x: 0, y: 0, width: 0, height: 0 };
    expect(clipped.x).toBeGreaterThanOrEqual(0);
    expect(clipped.y).toBeGreaterThanOrEqual(0);
    expect(clipped.x + clipped.width).toBeLessThanOrEqual(columns);
    expect(clipped.y + clipped.height).toBeLessThanOrEqual(ROWS);
  }
}

function buttonNodeForCommand(scene: ReturnType<typeof projectUi>, commandId: string) {
  const node = scene.nodes.find(
    (candidate) =>
      candidate.semantics?.role === "button" &&
      candidate.bindings.some((binding) => binding.commandId === commandId),
  );
  if (node === undefined) throw new Error(`missing button ${commandId}`);
  return node;
}

function compactHeight(rendered: NativeRendered, rootName = "composer"): number {
  const rootId = rendered.scene.nodes.find(
    (node) => node.semantics?.role === "region" && node.semantics.name === rootName,
  )?.id;
  const placements = rendered.result.layout.placements.filter((placement) => {
    if (placement.id === "18446744073709551615" || placement.id === rootId) return false;
    return placement.clippedRect !== null;
  });
  return Math.max(
    0,
    ...placements.map((placement) => {
      const rect = placement.clippedRect;
      return rect === null || rect === undefined ? 0 : rect.y + rect.height;
    }),
  );
}

function editorNodeForComposer(scene: ReturnType<typeof projectUi>) {
  const node = scene.nodes.find((candidate) => candidate.semantics?.role === "textbox");
  if (node === undefined) throw new Error("missing composer editor");
  return node;
}

describe("@sytui/ui composer", () => {
  it("composes a controlled editor with paired submit and cancel actions", async () => {
    const composer = Composer({
      label: "assistant",
      value: "draft",
      submitCommandId: "message.send",
      cancelCommandId: "message.cancel",
    });
    const scene = projectUi(composer);
    const registry = createActionRegistry();
    const seen: string[] = [];
    expect(
      registry.register("message.send", () => {
        seen.push("send");
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.register("message.cancel", () => {
        seen.push("cancel");
      }),
    ).toMatchObject({
      ok: true,
    });

    const submit = buttonNodeForCommand(scene, "message.send");
    await expect(
      registry.dispatch(scene, submit.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "message.send" } });
    await expect(
      registry.dispatch(scene, submit.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "message.send" } });
    expect(seen).toEqual(["send", "send"]);
    expect(nodeForCommand(scene, "message.send").semantics).toMatchObject({
      role: "textbox",
    });
  });

  it("does not route editor scrolling to submission", async () => {
    const composer = Composer({
      submitCommandId: "message.send",
      cancelCommandId: "message.cancel",
    });
    const scene = projectUi(composer);
    const registry = createActionRegistry();
    const seen: string[] = [];
    expect(
      registry.register("message.send", () => {
        seen.push("send");
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.register("message.cancel", () => {
        seen.push("cancel");
      }),
    ).toMatchObject({
      ok: true,
    });

    const editor = editorNodeForComposer(scene);
    expect(getElementByRole(composer, "textbox").props).toMatchObject({
      bindings: [
        { commandId: "message.send", pointerRoutes: [] },
        { commandId: "message.cancel", pointerRoutes: [] },
      ],
    });
    await expect(
      registry.dispatch(scene, editor.id, {
        kind: "pointer",
        gesture: "scroll",
        button: null,
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "action-not-found" } });
    expect(seen).toEqual([]);
  });

  it("keeps cancel available while loading and exposes status plus tool state", async () => {
    const tools: readonly ComposerTool[] = [
      { id: "search", label: "search", status: "running", detail: "looking" },
      { id: "write", label: "write", status: "queued" },
      { id: "done", label: "done", status: "success" },
    ];
    const composer = Composer({
      label: "assistant",
      loading: true,
      status: "loading",
      statusMessage: "waiting for tools",
      tools,
    });

    expect(composer.props).toMatchObject({
      semantics: {
        role: "region",
        name: "assistant",
        state: { disabled: false, expanded: true },
        description: "loading; 3 tools",
      },
    });
    const actions = getElementByRole(composer, "region", "assistant actions");
    expect(actions.props).toMatchObject({
      semantics: { name: "assistant actions", value: "loading" },
    });
    const editor = getElementByRole(composer, "textbox");
    expect(editor.props).toMatchObject({
      semantics: { role: "textbox", state: { disabled: false } },
      style: { interaction: { disabled: false, focusable: true } },
      bindings: [
        { commandId: "composer.submit", disabled: true },
        { commandId: "composer.cancel", disabled: false },
      ],
    });
    expect(
      getElement(
        actions,
        (candidate) => bindingCommandIds(candidate).includes("composer.submit"),
        "submit action",
      ).props.bindings,
    ).toMatchObject([{ commandId: "composer.submit", disabled: true }]);
    expect(
      getElement(
        actions,
        (candidate) => bindingCommandIds(candidate).includes("composer.cancel"),
        "cancel action",
      ).props,
    ).toMatchObject({
      bindings: [
        {
          commandId: "composer.cancel",
          disabled: false,
          keyboardRoutes: [{ keys: ["Escape"] }, { keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });
    expect(getElementByRole(composer, "status", "assistant status").props).toMatchObject({
      semantics: { role: "status", live: "polite" },
    });
    expect(getElementByRole(composer, "list").props).toMatchObject({
      semantics: { role: "list", value: "3 tools" },
    });
    expect(textOf(composer)).toContain("[~] search running: looking");

    const scene = projectUi(composer);
    const registry = createActionRegistry();
    const seen: string[] = [];
    expect(
      registry.register("composer.submit", () => {
        seen.push("submit");
      }),
    ).toMatchObject({
      ok: true,
    });
    expect(
      registry.register("composer.cancel", () => {
        seen.push("cancel");
      }),
    ).toMatchObject({
      ok: true,
    });
    const editorNode = editorNodeForComposer(scene);
    expect(editorNode.style.interaction).toMatchObject({ disabled: false, focusable: true });
    const editorTarget = renderAt(composer, 80).interaction.targets.find(
      (target) => target.nodeId === BigInt(editorNode.id),
    );
    expect(editorTarget).toMatchObject({ disabled: false, focusable: true });
    const cancel = buttonNodeForCommand(scene, "composer.cancel");

    await expect(
      registry.dispatch(scene, editorNode.id, { kind: "keyboard", key: "Escape" }),
    ).resolves.toMatchObject({
      ok: true,
      value: { commandId: "composer.cancel", inputRoute: "keyboard" },
    });
    await expect(
      registry.dispatch(scene, cancel.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: { commandId: "composer.cancel", inputRoute: "pointer" },
    });
    expect(seen).toEqual(["cancel", "cancel"]);
  });

  it("reports errors as an assertive status and supports successful messages", () => {
    const error = Composer({ label: "assistant", error: "request failed" });
    expect(getElementByRole(error, "status", "assistant error").props).toMatchObject({
      semantics: {
        role: "status",
        name: "assistant error",
        value: "request failed",
        live: "assertive",
      },
    });

    const success = Composer({
      label: "assistant",
      status: "success" satisfies ComposerStatus,
      statusMessage: "sent",
    });
    const status = getElementByRole(success, "status", "assistant status");
    expect(status.props).toMatchObject({
      semantics: { role: "status", name: "assistant status", value: "sent", live: "polite" },
    });
    expect(getElementByText(status, "sent").props).toMatchObject({ text: "sent" });
  });

  it("applies root visual styles to owned surfaces without touching caller content", () => {
    const attachment = Text({
      text: "report.pdf",
      className: "underline",
      style: { paint: { foreground: "success" } },
    });
    const nested = Text({ text: "nested", className: "italic" });
    const composer = Composer({
      className: "bg-surface fg-text",
      columns: 80,
      style: { layout: { gap: 2 }, paint: { background: "canvas", foreground: "muted" } },
      attachments: attachment,
      children: nested,
      status: "success",
      statusMessage: "sent",
      tools: [{ id: "search", label: "search", status: "running" }],
      partStyles: {
        root: { style: { paint: { background: "panel" } } },
        editor: { className: "bg-raised", style: { paint: { foreground: "accent" } } },
        actions: { className: "border-border" },
        status: { className: "italic" },
        tools: { className: "bg-raised" },
        tool: { className: "underline" },
        attachments: { className: "p-1" },
      },
    });
    const attachmentSurface = getElement(
      composer,
      (candidate) => candidate.children.includes(attachment),
      "attachment surface",
    );
    const editor = getElementByRole(composer, "textbox");
    const actions = getElementByRole(composer, "region", "composer actions");
    const status = getElementByRole(composer, "status");
    const tools = getElementByRole(composer, "list");
    const content = getElementByText(composer, "nested");
    expect(composer.props).toMatchObject({
      className: "bg-surface fg-text",
      style: { layout: { direction: "column", gap: 2 }, paint: { background: "panel" } },
    });
    expect(editor?.props).toMatchObject({
      className: "bg-surface fg-text bg-raised",
      style: { paint: { background: "panel", foreground: "accent" } },
    });
    expect(actions?.props.className).toBe("bg-surface fg-text border-border");
    expect(status?.props.className).toBe("bg-surface fg-text italic");
    expect(tools.props.className).toBe("bg-surface fg-text bg-raised");
    expect(getElementByRole(tools, "listitem").props.className).toBe(
      "bg-surface fg-text underline",
    );
    expect(attachmentSurface?.props.className).toBe("bg-surface fg-text p-1");
    expect(getElementByText(attachmentSurface, "report.pdf")).toBe(attachment);
    expect(content).toBe(nested);
    expect(attachment.props).toMatchObject({
      className: "underline",
      style: { paint: { foreground: "success" } },
    });

    const compact = Composer({ columns: 20, className: "col gap-1 p-1 bg-surface" });
    expect(getElementByRole(compact, "textbox").props.className).toBe("bg-surface");
  });

  it("keeps root part propagation property-safe", () => {
    const composer = Composer({
      columns: 80,
      className: cx("text-accent text-center flex-row flex-col bg-surface"),
      style: {
        glyphProfile: "ascii",
        paint: { background: "canvas" },
        utilities: "row",
        recipe: "ui-surface",
        variant: { layout: { direction: "row" } },
        conditions: ["narrow"],
      },
    });
    const editor = getElementByRole(composer, "textbox");
    expect(editor?.props.className).toBe("text-accent bg-surface");
    expect(editor?.props.style).toMatchObject({
      glyphProfile: "ascii",
      paint: { background: "canvas" },
    });
    for (const property of ["utilities", "recipe", "variant", "conditions"]) {
      expect(editor?.props.style).not.toHaveProperty(property);
    }
  });

  it.each(["界", "a\u0301", "👩‍💻", "क्ष", "กำ"])(
    "keeps %s tool rows cell-safe from 1 to 20 columns",
    (sample) => {
      for (let columns = 1; columns <= 20; columns += 1) {
        const composer = Composer({
          columns,
          tools: [
            {
              id: "unicode",
              label: `${sample} tool label`,
              status: "running",
              detail: `${sample} detail`,
            },
          ],
        });
        const tools = composer.children[2];
        const row = requireText(tools?.children[0]?.children[0]?.props.text);
        expect(
          graphemeSegments(row)
            .map((segment) => segment.text)
            .join(""),
        ).toBe(row);
        expect(graphemeSegments(row).some((segment) => segment.text === sample)).toBe(true);
      }
    },
  );

  it.each([20, 40, 80])(
    "keeps compact lifecycle surfaces to exact rows at %i columns",
    (columns) => {
      const renderComposer = (props: Parameters<typeof Composer>[0] = {}): number =>
        compactHeight(
          renderAt(
            Composer({
              columns,
              ...props,
            }),
            columns,
          ),
        );

      expect(renderComposer()).toBe(2);
      expect(renderComposer({ value: "first line\nsecond line" })).toBe(3);
      expect(renderComposer({ loading: true })).toBe(3);
      expect(renderComposer({ status: "success", statusMessage: "sent" })).toBe(3);
      expect(renderComposer({ attachments: Text({ text: "file.txt" }) })).toBe(3);
    },
  );

  it("keeps a root ID while automatically attaching a controller", async () => {
    const controller = new TextInputController({ value: "draft" });
    const renderer = createComponentTestRenderer(
      Composer({ id: "composer", columns: 40, controller }),
      { viewport: { columns: 40, rows: ROWS } },
    );
    try {
      const editor = renderer.screen.getByRole("textbox");
      await expect(renderer.user.clickTarget(editor)).resolves.toMatchObject({ ok: true });
      await expect(renderer.user.type("!")).resolves.toMatchObject({ ok: true });
      expect(controller.snapshot.value).toBe("draft!");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("restores editor focus after pointer submit and cancel", async () => {
    const submitController = new TextInputController({ value: "draft" });
    const submitRenderer = createComponentTestRenderer(
      Composer({ id: "submit-composer", columns: 40, controller: submitController }),
      {
        viewport: { columns: 40, rows: ROWS },
        actions: { "composer.submit": () => undefined },
      },
    );
    try {
      const editor = submitRenderer.screen.getByRole("textbox");
      await expect(submitRenderer.user.clickTarget(editor)).resolves.toMatchObject({ ok: true });
      const editorId = submitRenderer.output.semantic.focusedNodeId;
      await expect(
        submitRenderer.user.clickTarget(
          submitRenderer.screen.getByRole("button", { name: "send" }),
        ),
      ).resolves.toMatchObject({ ok: true });
      expect(submitRenderer.output.semantic.focusedNodeId).toBe(editorId);
      expect(submitController.snapshot.focused).toBe(true);
    } finally {
      expect(submitRenderer.dispose().ok).toBe(true);
    }

    const cancelController = new TextInputController({ value: "draft" });
    const cancelRenderer = createComponentTestRenderer(
      Composer({ id: "cancel-composer", columns: 40, controller: cancelController, loading: true }),
      {
        viewport: { columns: 40, rows: ROWS },
        actions: { "composer.cancel": () => undefined },
      },
    );
    try {
      const editor = cancelRenderer.screen.getByRole("textbox");
      await expect(cancelRenderer.user.clickTarget(editor)).resolves.toMatchObject({ ok: true });
      const editorId = cancelRenderer.output.semantic.focusedNodeId;
      await expect(
        cancelRenderer.user.clickTarget(
          cancelRenderer.screen.getByRole("button", { name: "stop" }),
        ),
      ).resolves.toMatchObject({ ok: true });
      expect(cancelRenderer.output.semantic.focusedNodeId).toBe(editorId);
      expect(cancelController.snapshot.focused).toBe(true);
    } finally {
      expect(cancelRenderer.dispose().ok).toBe(true);
    }
  });

  it.each(VIEWPORTS)("keeps the composer bounded at %i columns", (columns) => {
    const rendered = renderAt(
      Composer({
        label: "a long assistant prompt",
        value: "a message with a long unbroken token that should clip safely",
        placeholder: "write a long request",
        columns,
        tools: [
          {
            id: "inspect",
            label: "inspect files",
            status: "running",
            detail: "a long detail that must not move the actions outside the viewport",
          },
        ],
        status: "loading",
      }),
      columns,
    );
    bounded(rendered, columns);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "textbox")).toBe(true);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "list")).toBe(true);
    expect(JSON.stringify(rendered.cellFrame)).not.toContain("\u001b[");
  });
});
