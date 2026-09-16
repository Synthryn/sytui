import { describe, expect, it } from "vitest";

import { AppShell, StatusBar, Text } from "../src/index.ts";
import { projectUi, renderNative, requireRender } from "./helpers.ts";
import type { UIElement, UIPropValue } from "@sytui/jsx";
import type { SceneSnapshot } from "@sytui/spec";

function textContent(element: UIElement): string {
  const ownText =
    element.kind === "text" && typeof element.props.text === "string" ? element.props.text : "";
  return `${ownText}${element.children.map(textContent).join("")}`;
}

function frameText(element: UIElement, columns: number): string {
  const rendered = requireRender(
    renderNative(element, {
      actionPolicy: "allow-unmanaged",
      viewport: { columns, rows: 8 },
    }),
  );
  return rendered.result.frame.spans.map((span) => span.text).join("");
}

function isNoStatusText(node: SceneSnapshot["nodes"][number]): boolean {
  return node.props.kind === "text" && node.props.text === "no status";
}

function semanticRelationships(element: UIElement): readonly UIPropValue[] {
  const semantics = element.props.semantics;
  if (!isPropRecord(semantics)) {
    throw new Error("status test is missing semantic metadata");
  }
  const relationships = semantics.relationships;
  if (!isPropArray(relationships)) throw new Error("status test is missing relationships");
  return relationships;
}

function isPropRecord(
  value: UIPropValue | undefined,
): value is Readonly<Record<string, UIPropValue>> {
  return (
    value !== undefined && typeof value === "object" && value !== null && !Array.isArray(value)
  );
}

function isPropArray(value: UIPropValue | undefined): value is readonly UIPropValue[] {
  return Array.isArray(value);
}

describe("StatusBar", () => {
  it("shows the empty label only when items and custom content are empty", () => {
    const empty = StatusBar({ emptyLabel: "nothing reported" });
    const custom = StatusBar({ children: Text({ text: "ready" }) });
    const populated = StatusBar({
      items: [{ id: "state", label: "state", value: "ready" }],
    });

    expect(textContent(empty)).toBe("nothing reported");
    expect(textContent(custom)).toBe("ready");
    expect(textContent(populated)).toBe("state: ready");
    expect(projectUi(populated).nodes.some(isNoStatusText)).toBe(false);
  });

  it("keeps labels, values, Unicode, absent values, and disabled actions semantic", () => {
    const status = StatusBar({
      id: "status",
      label: "build status",
      compact: false,
      items: [
        { id: "unicode", label: "界面", value: "完了" },
        {
          id: "disabled",
          label: "offline",
          commandId: "offline.check",
          disabled: true,
        },
        { id: "run", label: "run", value: "ready", commandId: "build.run" },
      ],
      semantics: { role: "status", name: "build status announcer", value: "caller value" },
    });

    expect(textContent(status)).toBe("界面: 完了 | offline | run: ready");
    expect(status.props.semantics).toMatchObject({
      role: "status",
      name: "build status announcer",
      value: "caller value",
      live: "polite",
    });
    expect(status.children[2]?.props).toMatchObject({
      semantics: { role: "button", name: "offline", state: { disabled: true } },
      bindings: [{ commandId: "offline.check", disabled: true }],
    });
    expect(status.children[4]?.props).toMatchObject({
      semantics: { role: "button", name: "run", value: "ready", state: { disabled: false } },
    });
    expect(status.children[4]?.props).toMatchObject({ bindings: [{ commandId: "build.run" }] });
    expect(status.children[1]?.props).toMatchObject({ text: " | " });
  });

  it("preserves nonempty item whitespace and line breaks while bounding graphemes", () => {
    const status = StatusBar({
      columns: 80,
      separator: "\n | \n",
      items: [
        { id: "left", label: " left\n" },
        { id: "right", label: "right\t", value: " value\n" },
      ],
    });

    expect(textContent(status)).toBe(" left\n\n | \nright\t:  value\n");
  });

  it.each([
    { columns: 80, compact: false, expected: "run: ready" },
    { columns: 20, compact: true, expected: "ready" },
  ])(
    "keeps the first actionable value visible at $columns columns",
    ({ columns, compact, expected }) => {
      const status = StatusBar({
        label: "build status",
        compact,
        items: [
          { id: "run", label: "run", value: "ready", commandId: "build.run" },
          { id: "target", label: "target", value: "staging" },
        ],
      });

      const renderedText = frameText(status, columns);
      expect(renderedText).toContain(expected);
      expect(renderedText).not.toContain("no status");
    },
  );

  it("mounts an explicit status surface without adding an empty wrapper", () => {
    const callerStatus = StatusBar({
      id: "caller-status",
      label: "caller status",
      compact: true,
      items: [{ id: "run", label: "run", value: "ready", commandId: "build.run" }],
      semantics: { role: "status", name: "caller-owned status" },
    });
    const shell = AppShell({
      id: "app",
      columns: 20,
      rows: 8,
      statusBar: callerStatus,
      children: Text({ text: "content" }),
    });
    const footer = shell.children.find((child) => child === callerStatus);

    expect(footer).toBe(callerStatus);
    expect(semanticRelationships(shell)).toContain("caller-status");
    expect(textContent(shell)).not.toContain("no status");
    expect(textContent(shell)).toContain("ready");
    expect(frameText(shell, 20)).toContain("ready");
    expect(
      projectUi(shell).nodes.some((node) => node.semantics?.name === "caller-owned status"),
    ).toBe(true);
  });

  it("keeps required and higher-priority statuses while collapsing optional items", () => {
    const status = StatusBar({
      columns: 26,
      items: [
        { id: "required", label: "req", value: "yes", required: true },
        { id: "high", label: "h", value: "yes", priority: 10 },
        { id: "low", label: "low", value: "no", priority: 1 },
      ],
    });

    expect(textContent(status)).toContain("req: yes");
    expect(textContent(status)).toContain("h: yes");
    expect(textContent(status)).not.toContain("low: no");
    expect(status.props.semantics).toMatchObject({ value: "3 status items; 1 collapsed" });
  });

  it("renders explicit regions, no-color cues, replaceable parts, and focusable commands", () => {
    const status = StatusBar({
      id: "regions",
      columns: 80,
      noColor: true,
      items: [
        { id: "left", label: "state", value: "failed", region: "left", tone: "danger" },
        { id: "center", label: "mode", value: "insert", region: "center", required: true },
        { id: "right", label: "sync", value: "ok", region: "right", commandId: "sync" },
      ],
      partStyles: {
        left: { className: "fg-accent" },
        center: { className: "bold" },
        right: { className: "underline" },
      },
    });

    expect(status.children).toHaveLength(3);
    expect(status.children.map((child) => child.props.label)).toEqual([
      "status left",
      "status center",
      "status right",
    ]);
    expect(status.children.map((child) => child.props.className)).toEqual([
      "fg-accent",
      "bold",
      "underline",
    ]);
    expect(textContent(status)).toContain("[x] state: failed");
    expect(textContent(status)).toContain("insert");
    expect(textContent(status)).toContain("sync: ok");
    expect(status.children[2]?.children[0]?.props).toMatchObject({
      semantics: { role: "button", name: "sync" },
      bindings: [{ commandId: "sync" }],
    });
  });
});
