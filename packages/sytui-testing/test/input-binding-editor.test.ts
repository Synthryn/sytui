import { describe, expect, it } from "vitest";
import { TextInputController } from "@sytui/controllers";
import type { InputInteractionReceipt } from "@sytui/host-node";
import {
  createViewportElement,
  Input as NativeInput,
  retainInputController,
  type UIElement,
} from "@sytui/jsx";

import { renderComponent, type ComponentTestResult } from "../src/index.ts";

function Input(props: {
  readonly controller: TextInputController;
  readonly id?: bigint | string;
  readonly multiline?: boolean;
}): UIElement {
  const { controller, id, multiline = false } = props;
  const snapshot = controller.snapshot;
  const element = NativeInput({
    cursor: snapshot.cursor,
    ...(id === undefined ? {} : { id }),
    multiline,
    selectionEnd: snapshot.selectionEnd,
    selectionStart: snapshot.selectionStart,
    semantics: { role: "textbox", name: "input", value: snapshot.value },
    style: {
      interaction: { focusable: true },
      layout: {
        height: { kind: "cells", value: 1 },
        width: { kind: "cells", value: 40 },
      },
    },
    value: snapshot.value,
  });
  return retainInputController(element, controller, multiline);
}

function handled(result: ComponentTestResult<InputInteractionReceipt>): boolean {
  if (!result.ok) throw new Error(result.error.code);
  return result.value.handled;
}

describe("component test editor keyboard bridge", () => {
  it("discovers a retained controller without an explicit scene binding", async () => {
    const controller = new TextInputController();
    const renderer = renderComponent(() => Input({ controller }));

    const input = renderer.screen.getByRole("textbox", { name: "input" });
    expect(input.nodeId).toBe("9223372036854775808");
    expect((await renderer.user.clickTarget(input)).ok).toBe(true);
    expect((await renderer.user.fill("discovered")).ok).toBe(true);
    expect(controller.snapshot.value).toBe("discovered");
    expect(renderer.dispose().ok).toBe(true);
  });

  it("discovers a controller inside a viewport element", async () => {
    // Embedded native sources render through viewport elements; their inputs must stay typable.
    const controller = new TextInputController();
    const renderer = renderComponent(() => createViewportElement(() => Input({ controller })));

    const input = renderer.screen.getByRole("textbox", { name: "input" });
    expect((await renderer.user.clickTarget(input)).ok).toBe(true);
    expect((await renderer.user.type("embedded")).ok).toBe(true);
    expect(controller.snapshot.value).toBe("embedded");
    expect(renderer.dispose().ok).toBe(true);
  });

  it("types through the text route and fills through bounded edit commands", async () => {
    const controller = new TextInputController({ value: "draft" });
    const renderer = renderComponent(() => Input({ id: 4n, controller }), {
      focusedNodeId: 4n,
      inputBindings: [{ controller, nodeId: 4n }],
    });

    expect((await renderer.user.type("!")).ok).toBe(true);
    expect(controller.snapshot.value).toBe("draft!");
    expect(await renderer.user.fill("replacement")).toMatchObject({ ok: true });
    expect(controller.snapshot.value).toBe("replacement");
    expect(renderer.dispose().ok).toBe(true);
  });

  it("rejects fill without a focused text input and does not expose the value", async () => {
    const renderer = renderComponent(
      () => Input({ id: 5n, controller: new TextInputController() }),
      { focusedNodeId: null },
    );
    const result = await renderer.user.fill("private draft");

    expect(result).toMatchObject({
      error: {
        operation: "user.fill",
        received: ["none"],
        redacted: true,
      },
      ok: false,
    });
    expect(JSON.stringify(result)).not.toContain("private draft");
    expect(renderer.dispose().ok).toBe(true);
  });

  it("binds a controlled input under its explicit scene ID without a declared binding", async () => {
    const controller = new TextInputController();
    const renderer = renderComponent(() => Input({ id: 5n, controller }), { focusedNodeId: 5n });

    expect((await renderer.user.fill("draft")).ok).toBe(true);
    expect(controller.snapshot.value).toBe("draft");
    expect(renderer.dispose().ok).toBe(true);
  });

  it("binds a controlled input under a named scene ID", async () => {
    const controller = new TextInputController();
    const renderer = renderComponent(() => Input({ id: "draft-field", controller }));

    expect(
      (await renderer.user.clickTarget(renderer.screen.getByRole("textbox", { name: "input" }))).ok,
    ).toBe(true);
    expect((await renderer.user.fill("named")).ok).toBe(true);
    expect(controller.snapshot.value).toBe("named");
    expect(renderer.dispose().ok).toBe(true);
  });

  it("matches controller word, vertical, selection, and history shortcuts", async () => {
    const controller = new TextInputController({ value: "one, two\nthree" });
    const renderer = renderComponent(() => Input({ id: 1n, controller, multiline: true }), {
      focusedNodeId: 1n,
      inputBindings: [{ controller, multiline: true, nodeId: 1n }],
    });

    expect(handled(await renderer.user.keyboard("Home"))).toBe(true);
    expect(handled(await renderer.user.keyboard({ key: "ArrowRight", modifiers: ["alt"] }))).toBe(
      true,
    );
    expect(controller.snapshot.cursor).toBe(3);
    expect(handled(await renderer.user.keyboard("End"))).toBe(true);
    expect(handled(await renderer.user.keyboard({ key: "Backspace", modifiers: ["alt"] }))).toBe(
      true,
    );
    expect(controller.snapshot.value).toBe("one, two\n");

    expect(handled(await renderer.user.keyboard("ArrowUp"))).toBe(true);
    expect(handled(await renderer.user.keyboard({ key: "ArrowDown", modifiers: ["shift"] }))).toBe(
      true,
    );
    expect(controller.snapshot.selectionStart).not.toBe(controller.snapshot.selectionEnd);

    await renderer.user.keyboard("x");
    expect(handled(await renderer.user.keyboard({ key: "z", modifiers: ["ctrl"] }))).toBe(true);
    expect(handled(await renderer.user.keyboard({ key: "z", modifiers: ["meta", "shift"] }))).toBe(
      true,
    );
    expect(controller.snapshot.canUndo).toBe(true);

    expect(renderer.dispose().ok).toBe(true);
  });

  it("routes associated text once and gates newline insertion by multiline binding", async () => {
    const controller = new TextInputController();
    const renderer = renderComponent(() => Input({ id: 2n, controller }), {
      focusedNodeId: 2n,
      inputBindings: [{ controller, nodeId: 2n }],
    });
    const associated = await renderer.dispatch({
      key: "e",
      modifiers: [],
      routeGeneration: "1",
      text: "e\u0301",
      type: "key",
    });
    expect(associated).toMatchObject({ ok: true, value: { handled: true, route: "text" } });
    expect(controller.snapshot.value).toBe("e\u0301");
    expect(handled(await renderer.user.keyboard({ key: "Enter", modifiers: ["shift"] }))).toBe(
      false,
    );
    expect(controller.snapshot.value).toBe("e\u0301");
    expect(renderer.dispose().ok).toBe(true);

    const multiline = new TextInputController();
    const multilineRenderer = renderComponent(
      () => Input({ id: 3n, controller: multiline, multiline: true }),
      {
        focusedNodeId: 3n,
        inputBindings: [{ controller: multiline, multiline: true, nodeId: 3n }],
      },
    );
    expect(
      handled(await multilineRenderer.user.keyboard({ key: "Enter", modifiers: ["shift"] })),
    ).toBe(true);
    expect(multiline.snapshot.value).toBe("\n");
    expect(multilineRenderer.dispose().ok).toBe(true);
  });
});
