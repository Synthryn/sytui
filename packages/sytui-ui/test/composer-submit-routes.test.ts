import { describe, expect, it } from "vitest";

import { TextInputController } from "@sytui/controllers";
import { createComponentTestRenderer, type ComponentTestRenderer } from "@sytui/testing";
import { Composer, type ComposerProps } from "../src/index.ts";
import { getElementByRole, propArrayItem } from "./helpers.ts";

const VIEWPORT = { columns: 40, rows: 12 } as const;

interface Harness {
  readonly controller: TextInputController;
  readonly sent: number[];
  readonly cancelled: number[];
  readonly renderer: ComponentTestRenderer;
}

function harness(props: Partial<ComposerProps>, draft = "draft"): Harness {
  const controller = new TextInputController({ value: draft });
  const sent: number[] = [];
  const cancelled: number[] = [];
  const renderer = createComponentTestRenderer(
    Composer({ id: "composer", columns: VIEWPORT.columns, controller, ...props }),
    {
      viewport: VIEWPORT,
      actions: {
        "composer.submit": () => {
          sent.push(controller.snapshot.value.length);
        },
        "composer.cancel": () => {
          cancelled.push(1);
        },
      },
    },
  );
  return { controller, sent, cancelled, renderer };
}

async function focusEditor(subject: Harness): Promise<void> {
  const editor = subject.renderer.screen.getByRole("textbox");
  await expect(subject.renderer.user.clickTarget(editor)).resolves.toMatchObject({ ok: true });
  expect(subject.controller.snapshot.focused).toBe(true);
}

describe("Composer submitKeyboardRoutes", () => {
  it("keeps Control+Enter as the only editor submit route by default", async () => {
    const subject = harness({});
    try {
      await focusEditor(subject);
      await subject.renderer.user.keyboard("Enter");
      expect(subject.sent).toEqual([]);
      expect(subject.controller.snapshot.value).toBe("draft\n");
      await subject.renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] });
      expect(subject.sent).toEqual(["draft\n".length]);
    } finally {
      expect(subject.renderer.dispose().ok).toBe(true);
    }
  });

  it("submits once on a selected Enter route without appending a newline and leaves Shift+Enter as newline", async () => {
    const subject = harness({ submitKeyboardRoutes: [{ keys: ["Enter"] }] });
    try {
      await focusEditor(subject);
      await expect(subject.renderer.user.keyboard("Enter")).resolves.toMatchObject({ ok: true });
      expect(subject.sent).toEqual(["draft".length]);
      expect(subject.controller.snapshot.value).toBe("draft");

      await subject.renderer.user.keyboard({ key: "Enter", modifiers: ["shift"] });
      expect(subject.sent).toEqual(["draft".length]);
      expect(subject.controller.snapshot.value).toBe("draft\n");

      await subject.renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] });
      expect(subject.sent).toEqual(["draft".length]);
    } finally {
      expect(subject.renderer.dispose().ok).toBe(true);
    }
  });

  it("does not submit when multiline text is pasted", async () => {
    const subject = harness({ submitKeyboardRoutes: [{ keys: ["Enter"] }] }, "");
    try {
      await focusEditor(subject);
      await expect(subject.renderer.user.paste("one\ntwo")).resolves.toMatchObject({ ok: true });
      expect(subject.sent).toEqual([]);
      expect(subject.controller.snapshot.value).toBe("one\ntwo");
    } finally {
      expect(subject.renderer.dispose().ok).toBe(true);
    }
  });

  it("removes editor keyboard submission with an empty list but keeps the send button", async () => {
    const subject = harness({ submitKeyboardRoutes: [] });
    try {
      await focusEditor(subject);
      await subject.renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] });
      await subject.renderer.user.keyboard("Enter");
      expect(subject.sent).toEqual([]);
      await expect(
        subject.renderer.user.clickTarget(
          subject.renderer.screen.getByRole("button", { name: "send" }),
        ),
      ).resolves.toMatchObject({ ok: true });
      expect(subject.sent).toHaveLength(1);
    } finally {
      expect(subject.renderer.dispose().ok).toBe(true);
    }
  });

  it("treats each route object as an alternative", async () => {
    const subject = harness({
      submitKeyboardRoutes: [{ keys: ["Enter"] }, { keys: ["Control+Enter"] }],
    });
    try {
      await focusEditor(subject);
      await subject.renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] });
      await subject.renderer.user.keyboard("Enter");
      expect(subject.sent).toHaveLength(2);
    } finally {
      expect(subject.renderer.dispose().ok).toBe(true);
    }
  });

  it("blocks both submit routes while loading but keeps Escape cancellation", async () => {
    const subject = harness({ loading: true, submitKeyboardRoutes: [{ keys: ["Enter"] }] });
    try {
      await focusEditor(subject);
      await subject.renderer.user.keyboard("Enter");
      await subject.renderer.user.keyboard({ key: "Enter", modifiers: ["ctrl"] });
      expect(subject.sent).toEqual([]);
      await subject.renderer.user.keyboard("Escape");
      expect(subject.cancelled).toEqual([1]);
    } finally {
      expect(subject.renderer.dispose().ok).toBe(true);
    }
  });

  it("copies supplied routes into the editor submit binding and keeps them off the root element", () => {
    const keys = ["Enter"];
    const routes = [{ keys }];
    const element = Composer({ columns: 40, submitKeyboardRoutes: routes });
    keys.push("x");
    routes.push({ keys: ["F5"] });
    const editor = getElementByRole(element, "textbox");
    expect(propArrayItem(editor, "bindings", 0)).toMatchObject({
      commandId: "composer.submit",
      keyboardRoutes: [{ keys: ["Enter"] }],
    });
    expect(propArrayItem(editor, "bindings", 1)).toMatchObject({
      commandId: "composer.cancel",
      keyboardRoutes: [{ keys: ["Escape"] }],
    });
    expect("submitKeyboardRoutes" in element.props).toBe(false);
  });
});
