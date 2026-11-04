import { describe, expect, it } from "vitest";
import {
  bindingCommandIds,
  descendants,
  getElementByRole,
  projectUi,
  renderNative,
  textOf,
} from "./helpers.ts";
import {
  AgentStreamController,
  ApprovalQueueController,
  MAX_AGENT_STREAM_ENTRIES,
  StructuredToolPartController,
  structuredToolPartActions,
  type AgentStreamEntry,
} from "@sytui/controllers";
import type { UIElement, UIPropValue } from "@sytui/jsx";

import { AgentStream } from "../src/agent-stream.ts";
import { ApprovalQueue } from "../src/approval-queue.ts";
import { StructuredToolParts } from "../src/structured-tool-parts.ts";

const REPRESENTATIVE_STREAM_ENTRIES = 1_024;

function required<Value>(value: Value | undefined, message: string): Value {
  if (value === undefined) throw new Error(message);
  return value;
}

function semanticRole(element: UIElement): string | undefined {
  const semantics = element.props.semantics;
  if (!isPropRecord(semantics)) return undefined;
  const role = semantics.role;
  return typeof role === "string" ? role : undefined;
}

function semanticItems(element: UIElement): readonly UIElement[] {
  return descendants(element).filter((candidate) => semanticRole(candidate) === "listitem");
}

function isPropRecord(
  value: UIPropValue | undefined,
): value is Readonly<Record<string, UIPropValue>> {
  return (
    value !== undefined && value !== null && typeof value === "object" && !Array.isArray(value)
  );
}

describe("agent workflow catalogue", () => {
  it("renders bounded approval actions with stable per-request rows", () => {
    const controller = new ApprovalQueueController({
      pending: [
        { id: "shell-1", title: "run tests", risk: "medium", tool: "shell" },
        { id: "file-1", title: "write file", risk: "high", tool: "filesystem" },
      ],
    });
    const view = ApprovalQueue({ id: "approvals", controller });
    expect(getElementByRole(view, "listitem", "run tests")).toBeDefined();
    expect(getElementByRole(view, "listitem", "write file")).toBeDefined();
    expect(
      projectUi(view)
        .nodes.flatMap((node) => node.bindings)
        .filter((binding) => binding.commandId.startsWith("approval."))
        .map((binding) => binding.title)
        .toSorted(),
    ).toEqual([
      "approve run tests",
      "approve write file",
      "defer run tests",
      "defer write file",
      "reject run tests",
      "reject write file",
    ]);
    expect(view.props.semantics).toMatchObject({ value: "2 pending approvals" });
  });

  it("keeps Tab available for focus traversal instead of deferring an approval", () => {
    const view = ApprovalQueue({
      id: "approvals",
      requests: [{ id: "shell-1", title: "run tests", risk: "medium" }],
    });
    const bindings = projectUi(view).nodes.flatMap((node) => node.bindings);
    expect(bindings.map((binding) => binding.commandId)).toEqual(
      expect.arrayContaining(["approval.defer", "approval.reject"]),
    );
    const keys = bindings.flatMap((binding) =>
      binding.keyboardRoutes.flatMap((route) => route.keys),
    );
    expect(keys).toContain("d");
    expect(keys).toContain("r");
    expect(keys).not.toContain("Tab");
    expect(keys).not.toContain("Escape");
  });

  it("makes hidden pending approvals explicit", () => {
    const view = ApprovalQueue({
      id: "approvals",
      maxVisible: 1,
      requests: [
        { id: "shell-1", title: "run tests" },
        { id: "file-1", title: "write file" },
      ],
    });
    expect(JSON.stringify(view)).toContain("+1 more approvals");
  });

  it("maps stream lifecycle rows into the existing bounded transcript surface", () => {
    const controller = new AgentStreamController();
    expect(
      controller.append({
        id: "assistant-1",
        kind: "assistant",
        status: "running",
        content: "hello",
      }),
    ).toMatchObject({ ok: true });
    const view = AgentStream({ id: "stream", controller });
    expect(view.props.semantics).toMatchObject({ role: "log", name: "agent stream" });
    expect(view.children).toHaveLength(1);
    expect(JSON.stringify(view)).toContain("running");
  });

  it("projects direct stream rows into readable narrow tool rows with actions", () => {
    const entries: readonly AgentStreamEntry[] = [
      {
        id: "assistant-1",
        kind: "assistant",
        status: "running",
        content: "Inspecting the repository",
      },
      {
        id: "tool-1",
        kind: "tool",
        status: "failed",
        title: "run tests",
        tool: "shell",
        content: "npm test",
        error: "command failed",
      },
    ];
    const narrow = AgentStream({ id: "stream", columns: 20, entries });
    expect(narrow.props.semantics).toMatchObject({
      role: "log",
      name: "agent stream",
      value: "2 entries",
    });
    expect(textOf(narrow)).toContain("running · assistant");
    expect(JSON.stringify(narrow)).toContain("Inspecting the repository");
    expect(textOf(narrow)).toContain("failed · run tests");
    expect(JSON.stringify(narrow)).toContain("npm test");
    expect(JSON.stringify(narrow)).toContain("command failed");
    expect(narrow.children[0]?.props.semantics).toMatchObject({
      value: "running · assistant-1 · output: Inspecting the repository",
    });

    const buttons = descendants(narrow).filter((candidate) => semanticRole(candidate) === "button");
    expect(buttons.flatMap(bindingCommandIds).toSorted()).toEqual([
      "tool-part.cancel",
      "tool-part.expand",
      "tool-part.expand",
      "tool-part.retry",
    ]);
    const actionBindings = projectUi(narrow)
      .nodes.flatMap((node) => node.bindings)
      .filter((binding) => binding.commandId.startsWith("tool-part."));
    expect(actionBindings.map((binding) => binding.commandId).toSorted()).toEqual(
      buttons.flatMap(bindingCommandIds).toSorted(),
    );
    const keysFor = (commandId: string) =>
      actionBindings
        .filter((binding) => binding.commandId === commandId)
        .map((binding) => binding.keyboardRoutes.flatMap((route) => route.keys));
    expect(keysFor("tool-part.cancel")).toEqual([["Escape"]]);
    expect(keysFor("tool-part.retry")).toEqual([["r"]]);
    expect(keysFor("tool-part.expand")).toEqual([["Enter"], ["Enter"]]);
    for (const binding of actionBindings) {
      expect(binding.pointerRoutes).toEqual([{ gesture: "activate", button: "primary" }]);
    }
  });

  it("keeps the wide AgentStream transcript projection unchanged", () => {
    const view = AgentStream({
      id: "stream",
      columns: 80,
      entries: [{ id: "assistant-1", kind: "assistant", status: "running", content: "hello" }],
    });
    const row = required(semanticItems(view)[0], "missing transcript record");
    expect(row.props.label).toBe("running · assistant");
    expect(row.props.semantics).toMatchObject({
      role: "listitem",
      value: "running: hello",
    });
    expect(descendants(view).some((candidate) => semanticRole(candidate) === "button")).toBe(false);
  });

  it("renders wide AgentStream rows inside the native transcript scroll region", () => {
    const view = AgentStream({
      id: "stream",
      columns: 80,
      entries: [{ id: "assistant-1", kind: "assistant", status: "running", content: "hello" }],
    });
    const rendered = renderNative(view, { viewport: { columns: 80, rows: 12 } }).value;

    expect(rendered.cellFrame).toMatchObject({ columns: 80, rows: 12 });
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "log")).toBe(true);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "region")).toBe(true);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "listitem")).toBe(true);
  });

  it("keeps live-region semantics consistent across narrow and wide streams", () => {
    const controller = new AgentStreamController({
      entries: [{ id: "live", kind: "assistant", status: "running", content: "first" }],
    });
    const narrow = AgentStream({ id: "narrow", columns: 20, controller });
    const wide = AgentStream({ id: "wide", columns: 80, controller });
    expect(narrow.props.semantics).toMatchObject({ live: "polite" });
    expect(wide.props.semantics).toMatchObject({ live: "polite" });

    expect(controller.update("live", { content: "updated" })).toMatchObject({ ok: true });
    const updatedNarrow = AgentStream({ id: "narrow", columns: 20, controller });
    const updatedWide = AgentStream({ id: "wide", columns: 80, controller });
    expect(updatedNarrow.props.semantics).toMatchObject({ live: "polite" });
    expect(updatedWide.props.semantics).toMatchObject({ live: "polite" });

    const custom = AgentStream({
      id: "custom",
      columns: 20,
      entries: [{ id: "custom", kind: "assistant", status: "completed", content: "done" }],
      semantics: { role: "log", live: "off" },
    });
    expect(custom.props.semantics).toMatchObject({ live: "off" });

    const error = AgentStream({
      id: "error",
      columns: 20,
      entries: [{ id: "error", kind: "assistant", status: "completed", content: "done" }],
      status: "error",
      message: "stream failed",
    });
    expect(error.props.semantics).toMatchObject({ live: "assertive" });
  });

  it("keeps narrow controller streams anchored to the newest tail", () => {
    const controller = new AgentStreamController({
      entries: [
        { id: "old", kind: "assistant", status: "completed", content: "old" },
        { id: "current", kind: "assistant", status: "completed", content: "current" },
      ],
    });
    const initial = AgentStream({ id: "stream", columns: 20, controller, maxMaterialized: 1 });
    expect(textOf(initial)).toContain("current");
    expect(textOf(initial)).not.toContain("old");

    expect(
      controller.append({
        id: "next",
        kind: "tool",
        status: "running",
        tool: "shell",
        content: "new tail",
      }),
    ).toMatchObject({ ok: true });
    const appended = AgentStream({ id: "stream", columns: 20, controller, maxMaterialized: 1 });
    expect(textOf(appended)).toContain("new tail");
    expect(textOf(appended)).not.toContain("current");
    expect(appended.props.semantics).toMatchObject({
      value: "3 entries",
      description: "following tail; older entries omitted",
    });
  });

  it("maps only the requested tail window from a large direct stream", () => {
    let contentReads = 0;
    const entries: AgentStreamEntry[] = Array.from(
      { length: REPRESENTATIVE_STREAM_ENTRIES },
      (_, index) => ({
        id: `entry-${String(index)}`,
        kind: "assistant",
        status: "completed",
        get content() {
          contentReads += 1;
          return `entry ${String(index)}`;
        },
      }),
    );

    const view = AgentStream({ entries, maxMaterialized: 8 });

    expect(semanticItems(view)).toHaveLength(8);
    expect(contentReads).toBeLessThanOrEqual(16);
    expect(textOf(view)).toContain(`entry ${String(REPRESENTATIVE_STREAM_ENTRIES - 1)}`);
    expect(textOf(view)).not.toContain("entry 0");
    expect(view.props.semantics).toMatchObject({
      value: `${String(REPRESENTATIVE_STREAM_ENTRIES)} entries`,
      description: "following tail; older entries omitted",
    });
  });

  it("renders only the hot tail of a 65k-entry indexed stream", () => {
    const controller = new AgentStreamController();
    expect(
      controller.appendMany(
        Array.from({ length: MAX_AGENT_STREAM_ENTRIES }, (_, index) => ({
          id: `entry-${String(index)}`,
          kind: "assistant" as const,
          status: "completed" as const,
          content: `entry ${String(index)}`,
        })),
      ),
    ).toMatchObject({ ok: true });

    const view = AgentStream({ controller, maxMaterialized: 8 });

    expect(semanticItems(view)).toHaveLength(8);
    expect(textOf(view)).toContain("entry 65535");
    expect(textOf(view)).not.toContain("entry 0");
  });

  it("retains offset selection while keeping loading and error states bounded", () => {
    const entries: readonly AgentStreamEntry[] = Array.from({ length: 10 }, (_, index) => ({
      id: `entry-${String(index)}`,
      kind: "tool",
      status: "completed",
      content: `entry ${String(index)}`,
    }));
    const selected = AgentStream({
      entries,
      maxMaterialized: 3,
      followTail: false,
      offset: 2,
    });
    expect(textOf(selected)).toContain("entry 2");
    expect(textOf(selected)).not.toContain("entry 9");

    const loading = AgentStream({
      entries,
      status: "loading",
      loadingLabel: "waiting for agent",
    });
    expect(textOf(loading)).toContain("waiting for agent");

    const error = AgentStream({ entries, status: "error", message: "stream disconnected" });
    expect(textOf(error)).toContain("stream disconnected");
  });

  it("projects structured tool parts through the AgentStream surface without changing its default", () => {
    const controller = new StructuredToolPartController({
      parts: [
        {
          id: "part-1",
          messageId: "message-1",
          callId: "call-1",
          kind: "progress",
          status: "running",
          progress: 0.5,
          detail: "checking files",
        },
        {
          id: "part-2",
          messageId: "message-1",
          callId: "call-1",
          kind: "error",
          status: "failed",
          error: "command failed",
        },
      ],
    });
    const view = AgentStream({ id: "stream", partController: controller, maxMaterialized: 2 });
    expect(textOf(view)).toContain("progress: 50%");
    expect(textOf(view)).toContain("error: command failed");
    expect(JSON.stringify(view)).toContain("tool-part.retry");
    expect(view.props.semantics).toMatchObject({ role: "log", value: "2 tool parts" });
  });

  it("replaces rendered retry and cancel identities after a failed attempt", () => {
    const controller = new StructuredToolPartController({
      parts: [
        {
          id: "retry-part",
          messageId: "message-1",
          callId: "call-1",
          kind: "output",
          status: "running",
          output: "working",
        },
      ],
    });
    const initialPart = required(controller.partById("retry-part"), "missing initial part");
    const initialAction = required(
      structuredToolPartActions(initialPart)[0],
      "missing initial action",
    );
    expect(JSON.stringify(StructuredToolParts({ controller }))).toContain(initialAction.id);

    expect(controller.fail("retry-part", "failed")).toMatchObject({ ok: true });
    expect(controller.retry("retry-part")).toMatchObject({ ok: true });
    const retriedPart = required(controller.partById("retry-part"), "missing retried part");
    const retriedAction = required(
      structuredToolPartActions(retriedPart)[0],
      "missing retried action",
    );
    const retriedView = JSON.stringify(StructuredToolParts({ controller }));
    expect(retriedAction.id).not.toBe(initialAction.id);
    expect(retriedView).not.toContain(initialAction.id);
    expect(retriedView).toContain(retriedAction.id);
  });

  it("lazily projects only the visible AgentStream entry window", () => {
    let contentReads = 0;
    const entries: AgentStreamEntry[] = Array.from(
      { length: REPRESENTATIVE_STREAM_ENTRIES },
      (_, index) => ({
        id: `entry-${String(index)}`,
        kind: "tool",
        status: "completed",
        get content() {
          contentReads += 1;
          return `result ${String(index)}`;
        },
      }),
    );
    const view = StructuredToolParts({ entries, maxMaterialized: 4 });
    expect(view.children).toHaveLength(4);
    expect(contentReads).toBeLessThanOrEqual(8);
    expect(textOf(view)).toContain(`result ${String(REPRESENTATIVE_STREAM_ENTRIES - 1)}`);
    expect(textOf(view)).not.toContain("result 0");
  });
});
