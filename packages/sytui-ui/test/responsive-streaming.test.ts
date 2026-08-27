import { describe, expect, it } from "vitest";

import {
  AgentStreamController,
  TranscriptController,
  type StructuredToolPart,
} from "@sytui/controllers";
import { renderElement, type RenderedElement, type UIElement, type UIPropValue } from "@sytui/jsx";

import {
  AgentStream,
  Input,
  KeyboardLegend,
  Stack,
  StructuredToolParts,
  Transcript,
} from "../src/index.ts";
import { requireRender } from "./helpers.ts";

const VIEWPORTS = [20, 40, 80] as const;
const ROWS = 24;

function renderAt(element: UIElement, columns: number, rows = ROWS): RenderedElement {
  return requireRender(
    renderElement(element, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns, rows },
    }),
  );
}

function frameText(rendered: RenderedElement): string {
  return rendered.cellFrame.spans.map((span) => span.text).join("");
}

function boundedSurface(rendered: RenderedElement, columns: number, rows = ROWS): void {
  expect(rendered.cellFrame.columns).toBe(columns);
  expect(rendered.cellFrame.rows).toBe(rows);
  expect(rendered.cellFrame.cells).toHaveLength(columns * rows);
  for (const placement of rendered.result.layout.placements) {
    const clipped = placement.clippedRect;
    expect(placement.visible).toBe(clipped !== null);
    if (clipped === null) continue;
    expect(clipped.x).toBeGreaterThanOrEqual(0);
    expect(clipped.y).toBeGreaterThanOrEqual(0);
    expect(clipped.x + clipped.width).toBeLessThanOrEqual(columns);
    expect(clipped.y + clipped.height).toBeLessThanOrEqual(rows);
  }
}

function semanticName(element: UIElement): string | undefined {
  const semantics = element.props.semantics;
  if (!isPropRecord(semantics)) return undefined;
  return typeof semantics.name === "string" ? semantics.name : undefined;
}

function semanticRole(element: UIElement): string | undefined {
  const semantics = element.props.semantics;
  if (!isPropRecord(semantics)) return undefined;
  return typeof semantics.role === "string" ? semantics.role : undefined;
}

function isPropRecord(
  value: UIPropValue | undefined,
): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function required<Value>(value: Value | undefined, message: string): Value {
  if (value === undefined) throw new Error(message);
  return value;
}

function expectVisibleNode(rendered: RenderedElement, id: string, label: string): void {
  expect(
    rendered.result.layout.placements.find((placement) => placement.id === id)?.visible,
    `${label} should remain visible`,
  ).toBe(true);
}

function descendant(
  element: UIElement,
  predicate: (candidate: UIElement) => boolean,
): UIElement | undefined {
  if (predicate(element)) return element;
  for (const child of element.children) {
    const match = descendant(child, predicate);
    if (match !== undefined) return match;
  }
  return undefined;
}

function streamEntry(id: string, content: string) {
  return { id, kind: "assistant" as const, status: "completed" as const, content };
}

function toolPart(): StructuredToolPart {
  return {
    id: "tool-part-1",
    messageId: "message-1",
    callId: "call-1",
    kind: "output",
    status: "running",
    output: "working",
  };
}

describe("@sytui/ui responsive streaming surfaces", () => {
  it.each(VIEWPORTS)("keeps the stream, legend, and input usable at %i columns", (columns) => {
    const surface = Stack({
      children: [
        KeyboardLegend({
          id: "legend",
          items: [
            { keys: ["Enter"], label: "send" },
            { keys: ["Escape"], label: "cancel" },
          ],
        }),
        Input({ id: "prompt", label: "prompt", value: "hello" }),
        AgentStream({
          id: "stream",
          entries: [streamEntry("entry-1", "first response")],
        }),
      ],
    });
    const rendered = renderAt(surface, columns);
    boundedSurface(rendered, columns);

    const legend = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "keyboard shortcuts"),
      "missing keyboard legend",
    );
    const input = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "prompt"),
      "missing prompt input",
    );
    const stream = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "agent stream"),
      "missing agent stream",
    );
    expectVisibleNode(rendered, legend.id, "keyboard legend");
    expectVisibleNode(rendered, input.id, "prompt input");
    expectVisibleNode(rendered, stream.id, "agent stream");
    expect(frameText(rendered)).toContain("send");
    expect(frameText(rendered)).toContain("cancel");
    expect(rendered.interaction.focusOrder).toContain(BigInt(input.id));
  });

  it("re-resolves the same stream element through a resize burst", () => {
    const controller = new AgentStreamController({
      entries: [streamEntry("entry-1", "first"), streamEntry("entry-2", "tail")],
    });
    const stream = AgentStream({ id: "stream", controller, maxMaterialized: 1 });
    for (const columns of [20, 40, 80, 40, 20]) {
      const rendered = renderAt(stream, columns);
      boundedSurface(rendered, columns);
      expect(frameText(rendered)).toContain("tail");
      expect(rendered.scene.nodes.some((node) => node.semantics?.name === "agent stream")).toBe(
        true,
      );
    }
  });

  it("keeps appended stream rows anchored to the newest tail", () => {
    const controller = new AgentStreamController({
      entries: [streamEntry("entry-0", "old"), streamEntry("entry-1", "current")],
    });
    const stream = AgentStream({ id: "stream", controller, maxMaterialized: 1 });
    const initialRevision = controller.snapshot.revision;
    const initial = renderAt(stream, 80);
    expect(frameText(initial)).toContain("current");
    expect(frameText(initial)).not.toContain("old");

    expect(controller.append(streamEntry("entry-2", "new tail"))).toMatchObject({ ok: true });
    expect(controller.snapshot.revision).toBeGreaterThan(initialRevision);
    const appended = renderAt(stream, 80);
    expect(frameText(appended)).toContain("new tail");
    expect(frameText(appended)).not.toContain("current");
    expect(
      appended.scene.nodes.find((node) => node.semantics?.name === "agent stream"),
    ).toMatchObject({ semantics: { description: "following tail; older entries omitted" } });
  });

  it("retains an anchored transcript window from the controller snapshot", () => {
    const controller = new TranscriptController({
      followTail: false,
      entries: [
        { id: "entry-0", content: "entry 0", kind: "plain" },
        { id: "entry-1", content: "entry 1", kind: "plain" },
        { id: "entry-2", content: "entry 2", kind: "plain" },
      ],
    });
    const transcript = Transcript({ id: "transcript", controller, maxMaterialized: 2 });
    expect(frameText(renderAt(transcript, 40))).toContain("entry 0");
    expect(frameText(renderAt(transcript, 40))).not.toContain("entry 2");

    expect(controller.append({ id: "entry-3", content: "entry 3", kind: "plain" })).toMatchObject({
      ok: true,
    });
    expect(frameText(renderAt(transcript, 40))).toContain("entry 0");
    expect(frameText(renderAt(transcript, 40))).not.toContain("entry 3");

    expect(controller.setFollowTail(true)).toMatchObject({ ok: true });
    expect(frameText(renderAt(transcript, 40))).toContain("entry 3");
    expect(controller.snapshot.followTail).toBe(true);
  });

  it("stacks structured tool actions at 20 columns without losing focus targets", () => {
    const narrow = StructuredToolParts({ id: "parts", columns: 20, parts: [toolPart()] });
    const wide = StructuredToolParts({ id: "parts", columns: 80, parts: [toolPart()] });
    const actionPredicate = (candidate: UIElement): boolean =>
      candidate.children.some((child) => semanticRole(child) === "button");
    expect(descendant(narrow, actionPredicate)?.props.style).toMatchObject({
      layout: { direction: "column", width: { kind: "fraction", weight: 1 } },
    });
    expect(descendant(wide, actionPredicate)?.props.style).toMatchObject({
      layout: { direction: "row", width: { kind: "fraction", weight: 1 } },
    });

    const rendered = renderAt(narrow, 20);
    boundedSurface(rendered, 20);
    const buttons = rendered.scene.nodes.filter((node) => node.semantics?.role === "button");
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.style.interaction.focusable).toBe(true);
      expect(
        rendered.result.layout.placements.find((placement) => placement.id === button.id)?.visible,
      ).toBe(true);
      expect(rendered.interaction.focusOrder).toContain(BigInt(button.id));
    }
    expect(semanticName(narrow)).toBe("tool parts");
  });
});
