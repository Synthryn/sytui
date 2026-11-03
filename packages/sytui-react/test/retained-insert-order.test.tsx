import { expect, it } from "vitest";
import { Button, Dialog, createRoot } from "@sytui/react";
import { testRender } from "../../sytui-testing/src/index.ts";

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
  const renderer = testRender(root.source, { viewport });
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
