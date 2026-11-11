/** @jsxImportSource @sytui/react */
import { useState } from "react";
import { Button } from "sytui";
import { render } from "sytui/testing";

export function StatusPanel() {
  return (
    <view aria-label="status" className="flex-col gap-1 p-1 bg-muted border border-border">
      <text className="text-primary font-bold">ready</text>
      <view className="flex-row gap-1">
        <text className="text-muted-foreground">connected</text>
      </view>
    </view>
  );
}

function BuildDashboard({ onRun }: { readonly onRun: () => void }) {
  const [runs, setRuns] = useState(0);
  const [status, setStatus] = useState("ready");
  return (
    <view aria-label="build dashboard" className="flex-col">
      <text>{`runs: ${runs}`}</text>
      <text>{`status: ${status}`}</text>
      <Button
        onPress={() => {
          setRuns((current) => current + 1);
          setStatus("completed");
          onRun();
        }}
      >
        Run build
      </Button>
    </view>
  );
}

export async function testRunAction(): Promise<void> {
  const ran = { count: 0 };
  const runs = (): number => ran.count;
  const view = await render(<BuildDashboard onRun={() => void (ran.count += 1)} />, {
    columns: 20,
    rows: 8,
  });
  try {
    await view.user.keyboard("{Tab}{Enter}");
    if (runs() !== 1) throw new Error("keyboard action was not connected");
    if (!view.frame().includes("runs: 1")) {
      throw new Error("keyboard action did not rerender the view");
    }
    await view.user.press(view.getByRole("button", { name: "Run build" }));
    if (runs() !== 2 || !view.frame().includes("status: completed")) {
      throw new Error("pointer action was not connected");
    }
    if (
      !view.frame().includes("runs: 2") ||
      view
        .frame()
        .split("\n")
        .some((line) => line.length > 20)
    ) {
      throw new Error("pointer action did not rerender the narrow view");
    }
  } finally {
    await view.unmount();
  }
}
