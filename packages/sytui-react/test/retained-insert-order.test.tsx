import { expect, it } from "vitest";
import { Button, Dialog, ScrollArea, createRoot } from "@sytui/react";
import { testRender } from "../../sytui-testing/src/index.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

const viewport = { columns: 72, rows: 14 } as const;

function consent(labels: readonly string[]) {
  return (
    <Dialog id={10n} open>
      <view className="row gap-2">
        {labels.map((label) => (
          <Button key={label} label={label} />
        ))}
      </view>
    </Dialog>
  );
}

function labelsInRenderedOrder(screen: string, labels: readonly string[]): string[] {
  const line = screen.split("\n").find((candidate) => labels.some((l) => candidate.includes(l)));
  if (line === undefined) throw new Error(`no button row rendered:\n${screen}`);
  return labels
    .map((label) => ({ label, column: line.indexOf(label) }))
    .filter((entry) => entry.column >= 0)
    .toSorted((a, b) => a.column - b.column)
    .map((entry) => entry.label);
}

it("renders buttons inserted ahead of retained buttons in a Dialog row in element order", async () => {
  const labels = ["Deny", "Allow Once", "Workspace", "Always"];
  const root = createRoot();
  root.render(consent(["Workspace", "Always"]));
  const renderer = testRender(reactRootFrameSource(root), { viewport });
  try {
    root.render(consent(labels));
    await renderer.user.flush();
    const screen = renderer.screen.captureText();
    expect(labelsInRenderedOrder(screen, labels)).toEqual(labels);
  } finally {
    renderer.dispose();
    root.unmount();
  }
});

function grants(panels: readonly string[]) {
  return (
    <ScrollArea id={20n} style={{ layout: { height: { kind: "cells", value: 14 } } }}>
      <view className="col">
        {panels.length === 0 ? (
          <text>No grants</text>
        ) : (
          panels.map((name) => (
            <view key={name}>
              <text>{name}</text>
            </view>
          ))
        )}
      </view>
    </ScrollArea>
  );
}

it("renders keyed panels replacing a sole Text child in a ScrollArea Stack in order, from the top", async () => {
  const panels = Array.from({ length: 12 }, (_, i) => `panel-${String(i).padStart(2, "0")}`);
  const root = createRoot();
  root.render(grants([]));
  const renderer = testRender(reactRootFrameSource(root), { viewport });
  try {
    await renderer.user.flush();
    root.render(grants(panels));
    await renderer.user.flush();
    const rows = renderer.screen
      .captureText()
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("panel-"));
    expect(rows).toEqual(panels.slice(0, rows.length));
    expect(rows[0]).toBe("panel-00");
  } finally {
    renderer.dispose();
    root.unmount();
  }
});
