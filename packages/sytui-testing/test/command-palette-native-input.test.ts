import { describe, expect, it } from "vitest";
import { DialogController, TextInputController } from "@sytui/controllers";
import type { SceneNode } from "@sytui/spec";
import { createControllerSource } from "sytui";
import { createElement, View, type UIElement } from "@sytui/jsx";
import { collectSceneNodeIds } from "@sytui/jsx/_internal/semantic-projection";
import { Button, CommandPalette } from "@sytui/ui";

import { testRender } from "../src/index.ts";
import { createTestFrameSource } from "../../sytui/test/support/frame-producer.ts";

const INVOKER_ID = "palette-invoker";
const PALETTE_ID = "command-palette";
const QUERY_UI_ID = `${PALETTE_ID}:query`;
const CLOSE_COMMAND_ID = "command-palette.close";

const ITEMS = [
  { id: "settings", label: "Open settings" },
  { id: "profiles", label: "Profiles" },
  { id: "deploy", label: "Deploy application" },
] as const;

function renderPalette(queryController = new TextInputController()) {
  const dialogController = new DialogController({ invokerId: INVOKER_ID, open: true });
  const source = createControllerSource({
    controllers: { dialog: dialogController, query: queryController },
    source: createTestFrameSource({
      initialState: null,
      render: () =>
        View({
          children: [
            Button({ id: INVOKER_ID, label: "open command palette" }),
            ...(dialogController.snapshot.open
              ? [
                  CommandPalette({
                    id: PALETTE_ID,
                    items: ITEMS,
                    open: true,
                    queryController,
                    dialogController,
                    invokerId: INVOKER_ID,
                  }),
                ]
              : []),
          ],
        }),
    }),
  });
  const executedNodeIds: string[] = [];
  const renderer = testRender(source, {
    actions: {
      [CLOSE_COMMAND_ID]: () => {
        const result = dialogController.close();
        if (!result.ok) throw new Error(result.error.code);
      },
      "command-palette.execute": (context) => {
        executedNodeIds.push(context.nodeId);
      },
    },
    viewport: { columns: 60, rows: 12 },
  });
  return { dialogController, executedNodeIds, queryController, renderer };
}

function firstInput(element: UIElement): UIElement | undefined {
  if (element.kind === "input") return element;
  for (const child of element.children) {
    const input = firstInput(child);
    if (input !== undefined) return input;
  }
  return undefined;
}

function sceneIdFor(id: string): string {
  const sceneId = collectSceneNodeIds(createElement("input", { id })).values().next().value;
  if (sceneId === undefined) throw new Error("input element has no scene ID");
  return sceneId;
}

function sceneNodeByRoleAndName(
  nodes: readonly SceneNode[],
  role: string,
  name: string,
): SceneNode | undefined {
  return nodes.find((node) => node.semantics?.role === role && node.semantics.name === name);
}

describe("CommandPalette native query input", () => {
  it("routes native text to its query controller and filters without changing semantic relationships", async () => {
    const { queryController, renderer } = renderPalette();

    try {
      const expectedQuerySceneId = sceneIdFor(QUERY_UI_ID);

      const queryMatch = renderer.screen.getByRole("textbox", { name: "command search" });
      expect(queryMatch.node?.bounds).not.toBeNull();
      expect(renderer.screen.queryFocused()).toBe(queryMatch.node?.id);

      const queryNode = sceneNodeByRoleAndName(renderer.scene.nodes, "textbox", "command search");
      const resultsNode = renderer.scene.nodes.find((node) => node.semantics?.role === "list");
      const dialogNode = renderer.scene.nodes.find((node) => node.semantics?.role === "dialog");
      const querySceneId = queryNode?.id;
      const resultsSceneId = resultsNode?.id;
      expect(querySceneId).toBe(expectedQuerySceneId);
      expect(queryNode?.semantics?.relationships).toEqual([resultsSceneId]);
      expect(resultsNode?.semantics?.relationships).toContain(querySceneId);
      expect(dialogNode?.semantics?.relationships).toContain(querySceneId);
      expect(dialogNode?.semantics?.relationships).toContain(resultsSceneId);
      const queryPlacement = renderer.native.geometry?.placements.find(
        (placement) => placement.node === querySceneId,
      );
      expect(queryPlacement?.visible).toBe(true);
      expect(queryPlacement?.clippedRect).not.toBeNull();

      const receipt = await renderer.user.type("Profiles");
      expect(receipt).toMatchObject({ ok: true, value: { handled: true } });
      await renderer.user.idle();

      expect(queryController.snapshot.value).toBe("Profiles");
      const updatedQueryNode = sceneNodeByRoleAndName(
        renderer.scene.nodes,
        "textbox",
        "command search",
      );
      expect(updatedQueryNode?.id).toBe(querySceneId);
      expect(updatedQueryNode?.semantics?.relationships).toEqual([resultsSceneId]);
      expect(renderer.screen.getByRole("listitem", { name: "Profiles" })).toBeDefined();
      expect(renderer.screen.queryByRole("listitem", { name: "Open settings" })).toBeNull();
      expect(renderer.screen.queryByRole("listitem", { name: "Deploy application" })).toBeNull();
      const nativeText = renderer.native.applied.nativeFrame?.spans
        .map((span) => span.text)
        .join("");
      expect(nativeText).toContain("Profiles");
      expect(nativeText).not.toContain("Deploy application");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("keeps an over-limit controller draft editable across the query bound", async () => {
    const prefix = "Profiles";
    const queryLimit = 512;
    const initialValue = `${prefix}${" ".repeat(queryLimit - prefix.length)}Q`;
    const boundedValue = initialValue.slice(0, queryLimit);
    const queryController = new TextInputController({ value: initialValue });
    const { renderer } = renderPalette(queryController);

    try {
      expect(initialValue.length).toBe(queryLimit + 1);
      const query = renderer.screen.getByRole("textbox", { name: "command search" });
      const querySceneId = query.nodeId;
      expect(renderer.screen.queryFocused()).toBe(querySceneId);
      expect(queryController.snapshot.value).toBe(initialValue);
      expect(queryController.snapshot.cursor).toBe(initialValue.length);
      expect(queryController.snapshot.selectionStart).toBe(initialValue.length);
      expect(queryController.snapshot.selectionEnd).toBe(initialValue.length);
      expect(renderer.screen.getByRole("listitem", { name: "Profiles" })).toBeDefined();
      expect(renderer.screen.queryByRole("listitem", { name: "Open settings" })).toBeNull();
      expect(renderer.screen.queryByRole("listitem", { name: "Deploy application" })).toBeNull();
      const publicQuery = firstInput(
        CommandPalette({ id: PALETTE_ID, items: ITEMS, open: true, queryController }),
      );
      expect(publicQuery?.props.value).toBe(boundedValue);
      const queryNode = sceneNodeByRoleAndName(renderer.scene.nodes, "textbox", "command search");
      const resultsNode = renderer.scene.nodes.find((node) => node.semantics?.role === "list");
      expect(queryNode?.id).toBe(querySceneId);
      expect(queryNode?.semantics?.value).toBe(boundedValue);
      expect(resultsNode?.id).toBeDefined();
      expect(queryNode?.semantics?.relationships).toEqual([resultsNode?.id]);
      const nativeFrame = renderer.native.applied.nativeFrame;
      expect(nativeFrame?.spans.map((span) => span.text).join("")).toContain(prefix);
      expect(nativeFrame?.spans.map((span) => span.text).join("")).not.toContain("Q");
      expect(renderer.native.applied.nativeFrame?.columns).toBe(60);
      expect(renderer.native.applied.nativeFrame?.rows).toBe(12);

      await expect(renderer.user.keyboard("Backspace")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(queryController.snapshot.value).toBe(initialValue.slice(0, -1));
      expect(
        sceneNodeByRoleAndName(renderer.scene.nodes, "textbox", "command search")?.semantics?.value,
      ).toBe(boundedValue);
      expect(renderer.screen.getByRole("listitem", { name: "Profiles" })).toBeDefined();

      await expect(renderer.user.type("Q")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(queryController.snapshot.value).toBe(initialValue);
      await expect(renderer.user.keyboard("ArrowLeft")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      await expect(renderer.user.keyboard("Delete")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(queryController.snapshot.value).toBe(initialValue.slice(0, -1));
      expect(
        sceneNodeByRoleAndName(renderer.scene.nodes, "textbox", "command search")?.semantics?.value,
      ).toBe(boundedValue);
      expect(
        renderer.native.applied.nativeFrame?.spans.map((span) => span.text).join(""),
      ).not.toContain("Q");
      expect(sceneNodeByRoleAndName(renderer.scene.nodes, "textbox", "command search")?.id).toBe(
        querySceneId,
      );
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("keeps the query editable after newline paste normalization", async () => {
    const { queryController, renderer } = renderPalette();

    try {
      const query = renderer.screen.getByRole("textbox", { name: "command search" });
      const querySceneId = query.nodeId;
      expect(renderer.screen.queryFocused()).toBe(querySceneId);

      await expect(renderer.user.paste("Profiles\n")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(queryController.snapshot.value).toBe("Profiles\n");
      expect(queryController.snapshot.cursor).toBe("Profiles\n".length);
      expect(queryController.snapshot.selectionStart).toBe("Profiles\n".length);
      expect(queryController.snapshot.selectionEnd).toBe("Profiles\n".length);
      expect(renderer.screen.getByRole("listitem", { name: "Profiles" })).toBeDefined();
      const normalizedQuery = "Profiles ";
      const publicQuery = firstInput(
        CommandPalette({ id: PALETTE_ID, items: ITEMS, open: true, queryController }),
      );
      expect(publicQuery?.props.value).toBe(normalizedQuery);
      expect(
        sceneNodeByRoleAndName(renderer.scene.nodes, "textbox", "command search")?.semantics?.value,
      ).toBe(normalizedQuery);
      expect(sceneNodeByRoleAndName(renderer.scene.nodes, "textbox", "command search")?.id).toBe(
        querySceneId,
      );
      expect(
        renderer.native.applied.nativeFrame?.spans.map((span) => span.text).join(""),
      ).toContain("Profiles");
      expect(
        renderer.native.applied.nativeFrame?.spans.map((span) => span.text).join(""),
      ).not.toContain("\n");
      expect(renderer.native.applied.nativeFrame?.columns).toBe(60);
      expect(renderer.native.applied.nativeFrame?.rows).toBe(12);

      await expect(renderer.user.keyboard("Backspace")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(queryController.snapshot.value).toBe("Profiles");
      await expect(renderer.user.type("!")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(queryController.snapshot.value).toBe("Profiles!");
      expect(renderer.screen.queryByRole("listitem", { name: "Profiles" })).toBeNull();
      expect(sceneNodeByRoleAndName(renderer.scene.nodes, "textbox", "command search")?.id).toBe(
        querySceneId,
      );
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("selects a filtered command exactly once by Enter", async () => {
    const { executedNodeIds, renderer } = renderPalette();
    try {
      await expect(renderer.user.type("Profiles")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      const result = renderer.screen.getByRole("listitem", { name: "Profiles" });

      await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
      expect(renderer.screen.queryFocused()).toBe(result.nodeId);
      await expect(renderer.user.keyboard("Enter")).resolves.toMatchObject({ ok: true });

      expect(executedNodeIds).toEqual([result.nodeId]);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("selects a filtered command exactly once by pointer", async () => {
    const { executedNodeIds, renderer } = renderPalette();
    try {
      await expect(renderer.user.type("Profiles")).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      const result = renderer.screen.getByRole("listitem", { name: "Profiles" });

      await expect(renderer.user.clickTarget(result)).resolves.toMatchObject({ ok: true });

      expect(executedNodeIds).toEqual([result.nodeId]);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("refuses typing when the query is unfocused or unmounted and restores invoker focus on Escape", async () => {
    const { dialogController, queryController, renderer } = renderPalette();
    try {
      const query = renderer.screen.getByRole("textbox", { name: "command search" });
      const invoker = renderer.screen.getByRole("button", { name: "open command palette" });
      expect(renderer.screen.queryFocused()).toBe(query.nodeId);

      await expect(renderer.user.keyboard("Tab")).resolves.toMatchObject({ ok: true });
      expect(renderer.screen.queryFocused()).not.toBe(query.nodeId);
      await expect(renderer.user.type("ignored")).resolves.toMatchObject({
        ok: true,
        value: { handled: false },
      });
      expect(queryController.snapshot.value).toBe("");

      await expect(
        renderer.user.keyboard({ key: "Tab", modifiers: ["shift"] }),
      ).resolves.toMatchObject({ ok: true });
      expect(renderer.screen.queryFocused()).toBe(query.nodeId);
      await expect(renderer.user.keyboard("Escape")).resolves.toMatchObject({ ok: true });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(dialogController.snapshot.open).toBe(false);
      expect(renderer.screen.queryByRole("dialog", { name: "command palette" })).toBeNull();
      expect(renderer.screen.queryFocused()).toBe(invoker.nodeId);

      await expect(renderer.user.type("stale")).resolves.toMatchObject({
        ok: true,
        value: { handled: false },
      });
      expect(queryController.snapshot.value).toBe("");
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});
