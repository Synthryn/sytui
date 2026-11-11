import { createElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { useRenderContext } from "../src/react/index.ts";
import { Button, Dialog, DialogTrigger, Modal } from "../src/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";

function Application(): ReactElement {
  return createElement(
    DialogTrigger,
    null,
    createElement(Button, { id: "open" }, "open"),
    createElement(
      Modal,
      { isDismissable: true },
      createElement(
        Dialog,
        { "aria-label": "escape dialog" },
        createElement(Button, { id: "apply" }, "apply"),
      ),
    ),
  );
}

async function openDialog() {
  const input = new TestInput();
  const app = createHostedApp({
    ...appOptions(input, new TestOutput()),
    element: createElement(Application),
  });
  await app.start();
  await app.whenIdle();
  const nodes = () => app.interaction.artifacts?.accessibility.nodes ?? [];
  const open = nodes().find((node) => node.name === "open");
  if (open === undefined) throw new Error("open button missing");
  expect(app.interaction.focus(BigInt(open.id)).ok).toBe(true);
  input.emit("data", Buffer.from("\r"));
  expect((await app.step()).outcome).toBe("events");
  await app.whenIdle();
  const modal = () =>
    app.interaction.artifacts?.focusScopes.filter((scope) => scope.modal === true);
  expect(modal()?.length).toBe(1);
  return { app, input, modal, nodes, open: BigInt(open.id) };
}

describe("a closed modal dialog", () => {
  it("leaves no focus scope or accessibility node behind after Escape", async () => {
    const { app, modal, nodes, open } = await openDialog();
    try {
      const closed = await app.interaction.dispatchAsync({
        key: "Escape",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      });
      expect(closed).toMatchObject({ ok: true, value: { handled: true } });
      await app.whenIdle();
      expect(app.interaction.snapshot.focusedNodeId).toBe(open);
      expect(modal()).toEqual([]);
      expect(app.interaction.artifacts?.focusScopes.map((scope) => scope.id)).toEqual(["root"]);
      expect(nodes().map((node) => node.role)).not.toContain("dialog");
      expect(nodes().map((node) => node.name)).not.toContain("apply");
    } finally {
      await app.close();
    }
  });

  it("closes on a lone Escape byte delivered as terminal input", async () => {
    const { app, input, modal, nodes, open } = await openDialog();
    try {
      input.emit("data", Buffer.from("\u001b"));
      // A lone ESC is ambiguous until the parser's escape window passes; the next read resolves it.
      await app.step();
      expect((await app.step()).outcome).toBe("events");
      await app.whenIdle();
      expect(app.interaction.snapshot.focusedNodeId).toBe(open);
      expect(modal()).toEqual([]);
      expect(nodes().some((node) => node.role === "dialog")).toBe(false);
    } finally {
      await app.close();
    }
  });
});

describe("startup viewport", () => {
  it("renders a component that reads the render context once, against the real viewport", async () => {
    const seen: number[] = [];
    function Probe(): ReactElement {
      seen.push(useRenderContext().viewport.columns);
      return createElement("text", null, "probe");
    }
    const output = new TestOutput();
    output.columns = 37;
    output.rows = 9;
    const app = createHostedApp({
      ...appOptions(new TestInput(), output),
      element: createElement(Probe),
    });
    await app.start();
    await app.whenIdle();
    try {
      expect(seen).toEqual([37]);
    } finally {
      await app.close();
    }
  });
});

describe("Text selectable", () => {
  it("lets the pointer-selection controller see the text as selectable", async () => {
    const { Text } = await import("../src/index.ts");
    const { TextSelectionController } = await import("../src/controllers/index.ts");
    const selection = new TextSelectionController({ active: true });
    const app = createHostedApp({
      ...appOptions(new TestInput(), new TestOutput()),
      element: createElement(Text, { selectable: true }, "words"),
      textSelection: selection,
    });
    await app.start();
    await app.whenIdle();
    try {
      const spans = selection.snapshot.frame?.spans;
      expect(spans?.map((span) => span.text).join("")).toBe("words");
      expect(spans?.every((span) => span.selectable)).toBe(true);
    } finally {
      await app.close();
    }
  });
});
