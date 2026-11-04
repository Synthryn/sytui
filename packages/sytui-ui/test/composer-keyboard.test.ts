import { describe, expect, it } from "vitest";
import { createControllerSource } from "sytui";
import { testRender } from "@sytui/testing";
import { TextInputController } from "@sytui/controllers";
import { Composer } from "../src/index.ts";
import { createTestFrameSource } from "../../sytui/test/support/frame-producer.ts";

describe("Composer native keyboard access", () => {
  it("tabs to enabled Send, preserves the draft, and refuses loading activation", async () => {
    const draft = new TextInputController({ value: "keep this draft", multiline: true });
    let sends = 0;
    const app = createTestFrameSource({
      initialState: { loading: false },
      render: ({ loading }) =>
        Composer({
          label: "Message",
          controller: draft,
          columns: 80,
          height: 1,
          submitCommandId: "demo.send",
          submitLabel: "Send",
          loading,
          showCancel: false,
        }),
    });
    const source = createControllerSource({ source: app, controllers: { draft } });
    const renderer = testRender(source, {
      viewport: { columns: 80, rows: 24 },
      actions: {
        "demo.send": () => {
          sends += 1;
        },
      },
    });
    try {
      const editor = renderer.screen.getByRole("textbox", { name: "Message input" });
      expect((await renderer.user.clickTarget(editor)).ok).toBe(true);
      expect(draft.setSelection(5, 9).ok).toBe(true);
      await renderer.user.idle();
      const before = draft.snapshot;
      expect((await renderer.user.keyboard({ key: "Tab" })).ok).toBe(true);
      await renderer.user.idle();
      const send = renderer.screen.getByRole("button", { name: "Send" });
      renderer.screen.assertFocus(send.nodeId);
      expect((await renderer.user.keyboard({ key: "Enter" })).ok).toBe(true);
      await renderer.user.idle();
      expect(sends).toBe(1);
      expect(draft.snapshot.value).toBe(before.value);
      expect(draft.snapshot.cursor).toBe(before.cursor);
      expect(draft.snapshot.selectionStart).toBe(before.selectionStart);
      expect(draft.snapshot.selectionEnd).toBe(before.selectionEnd);
      expect((await renderer.user.clickTarget(send)).ok).toBe(true);
      await renderer.user.idle();
      expect(sends).toBe(2);
      app.setState({ loading: true });
      await app.whenIdle();
      await source.whenIdle();
      await renderer.user.idle();
      const disabled = renderer.screen.getByRole("button", { name: "Send" });
      expect(disabled.node?.state.disabled).toBe(true);
      await renderer.user.clickTarget(disabled);
      await renderer.user.idle();
      expect(sends).toBe(2);
    } finally {
      renderer.dispose();
      source.dispose();
      draft.dispose();
    }
  });

  it("sends on pointer activation without moving focus off the editor", async () => {
    const draft = new TextInputController({ value: "stay here", multiline: true });
    let sends = 0;
    const app = createTestFrameSource({
      initialState: null,
      render: () =>
        Composer({
          label: "Message",
          controller: draft,
          columns: 80,
          height: 1,
          submitCommandId: "demo.send",
          submitLabel: "Send",
          showCancel: false,
        }),
    });
    const source = createControllerSource({ source: app, controllers: { draft } });
    const renderer = testRender(source, {
      viewport: { columns: 80, rows: 24 },
      actions: {
        "demo.send": () => {
          sends += 1;
        },
      },
    });
    try {
      const editor = renderer.screen.getByRole("textbox", { name: "Message input" });
      expect((await renderer.user.clickTarget(editor)).ok).toBe(true);
      await renderer.user.idle();
      expect(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Send" }))).ok,
      ).toBe(true);
      await renderer.user.idle();
      expect(sends).toBe(1);
      renderer.screen.assertFocus(editor.nodeId);
    } finally {
      renderer.dispose();
      source.dispose();
      draft.dispose();
    }
  });

  it("keeps editor focus when a pointer submit starts loading and Tab then Enter cancels once", async () => {
    const draft = new TextInputController({ value: "long task", multiline: true });
    let sends = 0;
    let cancels = 0;
    const app = createTestFrameSource({
      initialState: { loading: false },
      render: ({ loading }) =>
        Composer({
          label: "Message",
          controller: draft,
          columns: 80,
          height: 1,
          submitCommandId: "demo.send",
          cancelCommandId: "demo.cancel",
          submitLabel: "Send",
          cancelLabel: "Cancel",
          loading,
        }),
    });
    const source = createControllerSource({ source: app, controllers: { draft } });
    const renderer = testRender(source, {
      viewport: { columns: 80, rows: 24 },
      actions: {
        "demo.send": () => {
          sends += 1;
          app.setState({ loading: true });
        },
        "demo.cancel": () => {
          cancels += 1;
        },
      },
    });
    try {
      const editor = renderer.screen.getByRole("textbox", { name: "Message input" });
      expect((await renderer.user.clickTarget(editor)).ok).toBe(true);
      await renderer.user.idle();
      expect(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "Send" }))).ok,
      ).toBe(true);
      await app.whenIdle();
      await source.whenIdle();
      await renderer.user.idle();
      expect(sends).toBe(1);
      const cancel = renderer.screen.getByRole("button", { name: "Cancel" });
      // The newly shown Cancel must not claim the press that started loading.
      renderer.screen.assertFocus(editor.nodeId);
      expect((await renderer.user.keyboard({ key: "Tab" })).ok).toBe(true);
      await renderer.user.idle();
      renderer.screen.assertFocus(cancel.nodeId);
      expect((await renderer.user.keyboard({ key: "Enter" })).ok).toBe(true);
      await renderer.user.idle();
      expect(cancels).toBe(1);
      expect(draft.snapshot.value).toBe("long task");
    } finally {
      renderer.dispose();
      source.dispose();
      draft.dispose();
    }
  });
});
