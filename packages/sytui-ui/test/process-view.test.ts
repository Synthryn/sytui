import { describe, expect, it } from "vitest";
import type { ProcessSessionOutputChunk, ProcessSessionSnapshot } from "@sytui/controllers";
import { lowerSemanticTree, type UIElement } from "@sytui/jsx";

import { ProcessView, PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER } from "../src/process-view.ts";
import { renderNative, semanticRole } from "./helpers.ts";

function snapshot(
  state: ProcessSessionSnapshot["state"],
  overrides: Partial<ProcessSessionSnapshot> = {},
): ProcessSessionSnapshot {
  return {
    kind: "process-session",
    revision: 1n,
    state,
    generation: 1n,
    command: { executable: "tool" },
    stdoutBytes: 0,
    stderrBytes: 0,
    outputBytes: 0,
    bufferedOutputBytes: 0,
    backpressured: false,
    inputBytes: 0,
    inputBackpressured: false,
    readersActive: state === "starting" || state === "running" || state === "stopping",
    childActive: state === "starting" || state === "running" || state === "stopping",
    cleanupPending: state === "stopping",
    aborted: false,
    stopReason: null,
    exit: null,
    error: null,
    cleanupFailures: [],
    listenerFailure: null,
    ...overrides,
  };
}

function textOf(element: UIElement): string {
  const text = element.props.text;
  return (typeof text === "string" ? text : "") + element.children.map(textOf).join("");
}

function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing child ${String(index)}`);
  return child;
}

function buttonForCommand(element: UIElement, commandId: string): UIElement {
  const button = element.children.find(
    (child) =>
      child.props.bindings !== undefined &&
      Array.isArray(child.props.bindings) &&
      child.props.bindings.some(
        (binding: unknown) =>
          typeof binding === "object" &&
          binding !== null &&
          !Array.isArray(binding) &&
          "commandId" in binding &&
          binding.commandId === commandId,
      ),
  );
  if (button === undefined) throw new Error(`missing button ${commandId}`);
  return button;
}

describe("ProcessView", () => {
  it.each([
    ["running", snapshot("running")],
    ["exited", snapshot("exited", { childActive: false, readersActive: false })],
    [
      "failed",
      snapshot("failed", {
        childActive: false,
        readersActive: false,
        error: { code: "spawn-failure", operation: "process-session.start" },
      }),
    ],
    [
      "cancelled",
      snapshot("exited", {
        childActive: false,
        readersActive: false,
        stopReason: "cancelled",
      }),
    ],
    ["restarting", snapshot("stopping", { stopReason: "restart" })],
  ] as const)("renders a distinct %s status", (status, source) => {
    const view = ProcessView({ snapshot: source, columns: 20 });
    expect(textOf(view)).toContain(`status: ${status}`);
    expect(view.props.semantics).toMatchObject({ value: status });
  });

  it("exposes cancel/restart controls with matching keyboard and pointer routes", () => {
    const running = ProcessView({
      snapshot: snapshot("running"),
      entries: [{ id: "line", message: "ready" }],
      columns: 20,
    });
    const runningControls = childAt(running, 1);
    const cancel = buttonForCommand(runningControls, "process.cancel");
    const restart = buttonForCommand(runningControls, "process.restart");
    expect(cancel.props.bindings).toEqual([
      expect.objectContaining({
        commandId: "process.cancel",
        disabled: false,
        keyboardRoutes: [{ keys: ["Control+C"] }, { keys: ["Escape"] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ]);
    expect(restart.props.bindings).toEqual([
      expect.objectContaining({ commandId: "process.restart", disabled: true }),
    ]);

    const exited = ProcessView({
      snapshot: snapshot("exited", { childActive: false, readersActive: false }),
      columns: 20,
    });
    expect(buttonForCommand(childAt(exited, 1), "process.restart").props.bindings).toEqual([
      expect.objectContaining({ commandId: "process.restart", disabled: false }),
    ]);
  });

  it("keeps output native, selectable, searchable, and bounded", () => {
    const output: ProcessSessionOutputChunk[] = [
      { generation: 2n, stream: "stdout", bytes: new TextEncoder().encode("ignored\n") },
      { generation: 2n, stream: "stderr", bytes: new TextEncoder().encode("needle\n") },
    ];
    const view = ProcessView({
      status: "running",
      output,
      search: "NEEDLE",
      maxMaterialized: 1,
      selectable: true,
      columns: 20,
    });
    const outputView = childAt(view, 2);
    expect(outputView.props.semantics).toMatchObject({
      role: "log",
      value: "1 matching entry of 2",
    });
    expect(textOf(outputView)).toContain("needle");
    expect(textOf(outputView)).not.toContain("ignored");
    const row = outputView.children.find((child) => semanticRole(child) === "listitem");
    expect(row?.children[0]?.props.selectable).toBe(true);
  });

  it("shows explicit empty and failure output states without colour-only meaning", () => {
    const empty = ProcessView({ status: "exited", noColor: true, columns: 20 });
    expect(textOf(empty)).toContain("process exited without output");
    expect(textOf(empty)).toContain("status: exited");
    expect(childAt(empty, 0).children[0]?.props.style).toBeUndefined();

    const failed = ProcessView({
      snapshot: snapshot("failed", {
        childActive: false,
        readersActive: false,
        error: { code: "process-failure", operation: "process-session.process" },
      }),
      noColor: true,
      columns: 20,
    });
    expect(textOf(failed)).toContain("status: failed");
    expect(textOf(failed)).toContain("process failed: process-failure");
    expect(childAt(failed, 2).children[0]?.props.semantics).toMatchObject({
      role: "status",
      value: "process failed: process-failure",
    });
  });

  it("honours replaceable parts and remains renderable in a forced-cell viewport", () => {
    const view = ProcessView({
      id: "job",
      status: "running",
      lines: ["café"],
      columns: 1,
      partStyles: {
        root: { className: "bold" },
        status: { className: "dim" },
        controls: { className: "p-1" },
        output: { className: "border-border" },
        cancel: { className: "fg-danger" },
      },
    });
    expect(view.props.className).toContain("bold");
    expect(childAt(view, 0).props.className).toContain("dim");
    expect(childAt(view, 1).props.className).toContain("p-1");
    expect(childAt(view, 2).props.className).toContain("border-border");
    expect(childAt(childAt(view, 1), 0).props.className).toContain("fg-danger");
    const projected = lowerSemanticTree(view, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 1, rows: 5 },
    });
    expect(projected).toMatchObject({ ok: true });
    const native = renderNative(view, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 1, rows: 5 },
    });
    expect(native.value.cellFrame.cells).toHaveLength(5);
  });

  it("marks oversized chunk input with a visible bounded fallback", () => {
    const chunks = Array.from({ length: 8_193 }, (_, index) => ({
      generation: 1n,
      stream: "stdout" as const,
      bytes: new TextEncoder().encode(String(index)),
    }));
    const view = ProcessView({ outputChunks: chunks, columns: 20 });
    expect(textOf(view)).toContain(PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER);
  });
});
