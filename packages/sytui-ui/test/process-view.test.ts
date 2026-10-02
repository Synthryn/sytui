import { describe, expect, it, vi } from "vitest";
import {
  ProcessSession,
  type ProcessSessionOutputChunk,
  type ProcessSessionSnapshot,
} from "@sytui/controllers";
import { lowerSemanticTree, type UIElement } from "@sytui/jsx";

import {
  MAX_PROCESS_VIEW_OUTPUT_BYTES,
  MAX_PROCESS_VIEW_OUTPUT_CHUNKS,
  ProcessView,
  PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER,
} from "../src/process-view.ts";
import { normalizeOutput } from "../src/process-view-validation.ts";
import { LogViewer, LogViewerController } from "../src/log-viewer.ts";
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

function trackIndexedReads<T>(values: T[]): { readonly values: T[]; readonly indices: number[] } {
  const indices: number[] = [];
  const tracked = new Proxy(values, {
    get(target, property, receiver) {
      if (typeof property === "string" && /^(0|[1-9]\d*)$/u.test(property))
        indices.push(Number(property));
      const result: unknown = Reflect.get(target, property, receiver);
      return result;
    },
  });
  return { values: tracked, indices };
}

const processViewHistorySources = [
  {
    source: "output",
    render: (history: readonly ProcessSessionOutputChunk[]) =>
      ProcessView({ output: history, columns: 80, maxMaterialized: 2 }),
  },
  {
    source: "outputChunks",
    render: (history: readonly ProcessSessionOutputChunk[]) =>
      ProcessView({ outputChunks: history, columns: 80, maxMaterialized: 2 }),
  },
];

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

  it("keeps process and retained-log controllers observational across double renders", () => {
    const process = new ProcessSession({
      spawn: () => {
        throw new Error("the presentation must not spawn a process");
      },
    });
    const drain = vi.spyOn(process, "drainOutput");
    const logs = new LogViewerController({ entries: [{ id: "ready", message: "ready" }] });
    const before = logs.snapshot;
    const first = ProcessView({ controller: process, logController: logs, columns: 20 });
    const second = ProcessView({ controller: process, logController: logs, columns: 20 });

    expect(drain).not.toHaveBeenCalled();
    expect(logs.snapshot.revision).toBe(before.revision);
    expect(logs.snapshot.entries).toEqual(before.entries);
    expect(textOf(first)).toBe(textOf(second));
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

  it("preserves mixed output order and decoder state per generation and stream", () => {
    const output: Array<ProcessSessionOutputChunk | string> = [
      { generation: 1n, stream: "stdout", bytes: new Uint8Array([0xf0]) },
      "middle",
      { generation: 1n, stream: "stderr", bytes: new TextEncoder().encode("error") },
      { generation: 1n, stream: "stdout", bytes: new Uint8Array([0x9f, 0x98, 0x80]) },
    ];
    const view = ProcessView({ output, columns: 20, maxMaterialized: 8 });
    const outputView = childAt(view, 2);
    const text = textOf(outputView);

    expect(text.indexOf("middle")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("middle")).toBeLessThan(text.indexOf("error"));
    expect(text.indexOf("error")).toBeLessThan(text.indexOf("😀"));
    expect(text).not.toContain("�");
  });

  it("places incomplete stream tails before later interleaved output", () => {
    const view = ProcessView({
      outputChunks: [
        { generation: 1n, stream: "stdout", bytes: new Uint8Array([0x61, 0xf0]) },
        { generation: 1n, stream: "stderr", bytes: new TextEncoder().encode("error") },
      ],
      columns: 80,
    });
    const rows = childAt(view, 2).children;

    expect(rows.map(textOf)).toEqual(["[stdout] INFO a�", "[stderr] ERROR error"]);
  });

  it("merges a flushed tail with same-chunk text before lowering", () => {
    const view = ProcessView({
      outputChunks: [{ generation: 1n, stream: "stdout", bytes: new Uint8Array([0x61, 0xf0]) }],
      columns: 80,
    });

    expect(childAt(view, 2).children.map(textOf)).toEqual(["[stdout] INFO a�"]);
    expect(
      lowerSemanticTree(view, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 80, rows: 5 },
      }),
    ).toMatchObject({ ok: true });
  });

  it.each([
    ["2-byte", "stdout", [0xc3, 0xa9]],
    ["3-byte", "stderr", [0xe2, 0x82, 0xac]],
  ] as const)(
    "does not decode a truncated %s sequence as replacement text",
    (name, stream, sequence) => {
      const bytes = new Uint8Array(MAX_PROCESS_VIEW_OUTPUT_BYTES + 1).fill(0x78);
      bytes.set(sequence, 0);
      const view = ProcessView({
        outputChunks: [{ generation: 1n, stream, bytes }],
        columns: 80,
      });

      const outputIndex = view.children.findIndex((child) => semanticRole(child) === "log");
      expect(outputIndex).toBeGreaterThanOrEqual(0);
      const output = childAt(view, outputIndex);
      expect(textOf(view)).toContain(PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER);
      expect(textOf(output)).toContain(`[${stream}]`);
      expect(textOf(output)).not.toContain("�");
    },
  );

  it("keeps truncated UTF-8 boundaries clean across interleaved streams", () => {
    const stdoutPrefix = new Uint8Array([0xf0]);
    const stdoutSuffix = new Uint8Array(MAX_PROCESS_VIEW_OUTPUT_BYTES - 11).fill(0x78);
    stdoutSuffix.set([0x9f, 0x98, 0x80], 0);
    const view = ProcessView({
      outputChunks: [
        { generation: 1n, stream: "stdout", bytes: stdoutPrefix },
        { generation: 1n, stream: "stderr", bytes: new TextEncoder().encode("interleaved") },
        { generation: 1n, stream: "stdout", bytes: stdoutSuffix },
      ],
      columns: 80,
    });

    const outputIndex = view.children.findIndex((child) => semanticRole(child) === "log");
    expect(outputIndex).toBeGreaterThanOrEqual(0);
    const output = childAt(view, outputIndex);
    expect(textOf(view)).toContain(PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER);
    expect(textOf(output)).toContain("interleaved");
    expect(textOf(output)).not.toContain("�");
  });

  it("drops orphaned continuation prefixes at a chunk-count boundary", () => {
    const chunks = [
      { generation: 1n, stream: "stdout" as const, bytes: new Uint8Array([0xf0]) },
      { generation: 1n, stream: "stdout" as const, bytes: new Uint8Array([0x9f]) },
      { generation: 1n, stream: "stdout" as const, bytes: new Uint8Array([0x98]) },
      { generation: 1n, stream: "stdout" as const, bytes: new Uint8Array([0x80]) },
      ...Array.from({ length: MAX_PROCESS_VIEW_OUTPUT_CHUNKS - 3 }, () => ({
        generation: 1n,
        stream: "stdout" as const,
        bytes: new Uint8Array([0x78]),
      })),
    ];
    const view = ProcessView({
      outputChunks: chunks,
      columns: 80,
      maxMaterialized: MAX_PROCESS_VIEW_OUTPUT_CHUNKS,
    });

    expect(textOf(view)).toContain(PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER);
    expect(textOf(view)).not.toContain("�");
  });

  it("drops orphaned UTF-8 continuations at the retained-history boundary", () => {
    const output: ProcessSessionOutputChunk[] = Array.from(
      { length: MAX_PROCESS_VIEW_OUTPUT_CHUNKS + 1 },
      () => ({ generation: 1n, stream: "stdout" as const, bytes: new Uint8Array([0x78]) }),
    );
    output[0] = { generation: 1n, stream: "stdout", bytes: new Uint8Array([0xf0]) };
    output[1] = { generation: 1n, stream: "stdout", bytes: new Uint8Array([0x9f]) };
    const normalized = normalizeOutput(output);

    expect(normalized.omitted).toBe(true);
    expect(normalized.entries).toHaveLength(MAX_PROCESS_VIEW_OUTPUT_CHUNKS - 1);
    expect(normalized.entries[0]?.message).toBe("x");
    expect(normalized.entries.some((entry) => entry.message?.includes("�"))).toBe(false);
    expect(normalized.entries.at(-1)?.message).toBe("x");
  });

  it("drops split continuation prefixes at a byte-limit boundary", () => {
    const chunks = [
      { generation: 1n, stream: "stdout" as const, bytes: new Uint8Array([0xf0]) },
      { generation: 1n, stream: "stdout" as const, bytes: new Uint8Array([0x9f]) },
      { generation: 1n, stream: "stdout" as const, bytes: new Uint8Array([0x98]) },
      { generation: 1n, stream: "stdout" as const, bytes: new Uint8Array([0x80]) },
      {
        generation: 1n,
        stream: "stdout" as const,
        bytes: new Uint8Array(MAX_PROCESS_VIEW_OUTPUT_BYTES - 3).fill(0x78),
      },
    ];
    const view = ProcessView({ outputChunks: chunks, columns: 80 });

    expect(textOf(view)).toContain(PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER);
    expect(textOf(view)).not.toContain("�");
  });

  it("preserves a complete scalar when its lead chunk remains retained", () => {
    const chunks = [
      { generation: 1n, stream: "stdout" as const, bytes: new Uint8Array([0x78]) },
      { generation: 1n, stream: "stdout" as const, bytes: new Uint8Array([0xf0]) },
      {
        generation: 1n,
        stream: "stdout" as const,
        bytes: new Uint8Array([0x9f, 0x98, 0x80]),
      },
      ...Array.from({ length: MAX_PROCESS_VIEW_OUTPUT_CHUNKS - 2 }, () => ({
        generation: 1n,
        stream: "stdout" as const,
        bytes: new Uint8Array([0x78]),
      })),
    ];
    const view = ProcessView({
      outputChunks: chunks,
      columns: 80,
      followTail: false,
      maxMaterialized: MAX_PROCESS_VIEW_OUTPUT_CHUNKS,
    });

    expect(textOf(view)).toContain("😀");
    expect(textOf(view)).not.toContain("�");
  });

  it("keeps the omission receipt before retained output", () => {
    const chunks = Array.from({ length: 8_193 }, (_, index) => ({
      generation: 1n,
      stream: "stdout" as const,
      bytes: new TextEncoder().encode(String(index)),
    }));
    const view = ProcessView({ outputChunks: chunks, columns: 20, maxMaterialized: 8_192 });
    const markerIndex = view.children.findIndex(
      (child) => textOf(child) === PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER,
    );
    const outputIndex = view.children.findIndex((child) => semanticRole(child) === "log");

    expect(markerIndex).toBeGreaterThanOrEqual(0);
    expect(outputIndex).toBeGreaterThan(markerIndex);
    expect(childAt(view, outputIndex).props.semantics).toMatchObject({
      value: "8192 entries",
    });
    expect(childAt(view, outputIndex).children).toHaveLength(512);
    expect(textOf(childAt(view, outputIndex))).toContain("0");
  });

  it("keeps a legitimate caller entry whose ID resembles the omission receipt", () => {
    const view = ProcessView({
      entries: [{ id: "process-output-truncation", message: "legitimate output" }],
      columns: 20,
    });

    expect(
      view.children.some((child) => textOf(child) === PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER),
    ).toBe(false);
    expect(textOf(view)).toContain("legitimate output");
  });

  it.each(processViewHistorySources)(
    "reads only the retained suffix of large $source history",
    ({ render }) => {
      const length = MAX_PROCESS_VIEW_OUTPUT_CHUNKS + 5;
      const history: ProcessSessionOutputChunk[] = Array.from({ length }, (_, index) => ({
        generation: 1n,
        stream: "stdout" as const,
        bytes: new TextEncoder().encode(String(index)),
      }));
      history[length - 1] = {
        generation: 1n,
        stream: "stderr",
        bytes: new TextEncoder().encode("failure"),
      };
      const { values, indices: accesses } = trackIndexedReads(history);
      const view = render(values);
      const outputIndex = view.children.findIndex((child) => semanticRole(child) === "log");

      expect(accesses).toEqual(
        Array.from(
          { length: MAX_PROCESS_VIEW_OUTPUT_CHUNKS },
          (_, index) => index + length - MAX_PROCESS_VIEW_OUTPUT_CHUNKS,
        ),
      );
      expect(outputIndex).toBeGreaterThanOrEqual(0);
      expect(textOf(view)).toContain(PROCESS_VIEW_OUTPUT_TRUNCATION_MARKER);
      expect(childAt(view, outputIndex).children.map(textOf)).toEqual([
        `[stdout] INFO ${length - 2}`,
        "[stderr] ERROR failure",
      ]);
    },
  );

  it("adds a bounded stream cue to narrow no-color logs", () => {
    const view = LogViewer({
      entries: [{ id: "stderr", message: "failed", level: "error", stream: "stderr" }],
      columns: 20,
      noColor: true,
    });
    expect(textOf(view)).toContain("[stderr] failed");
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
