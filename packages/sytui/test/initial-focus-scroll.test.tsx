import { useState, type ReactElement } from "react";
import { describe, expect, it, onTestFinished } from "vitest";
import { Button, Input } from "../src/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

async function show(page: ReactElement): Promise<RenderResult> {
  const shown = await render(page, { columns: 24, rows: 4 });
  onTestFinished(() => shown.unmount());
  return shown;
}

const list = (rows: readonly ReactElement[], offsetRow?: number): ReactElement => (
  <div
    className="flex h-full flex-col overflow-y-auto"
    {...(offsetRow === undefined ? {} : { offsetRow })}
  >
    {rows}
  </div>
);

const numbers = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const lines = numbers.map((n) => <div key={n}>{`line ${n}`}</div>);
const buttons = numbers.map((n) => <Button key={n} size="small">{`button ${n}`}</Button>);

const firstLine = (shown: RenderResult) => shown.frame().split("\n")[0];

const fields = numbers.map((n) => (
  <Input key={n} aria-label={`f${n}`} defaultValue={`field ${n}`} />
));

function Pages(): ReactElement {
  const [open, setOpen] = useState(false);
  return open ? list(buttons, 4) : <Button onPress={() => setOpen(true)}>open</Button>;
}

describe("a list mounted at a row", () => {
  it("stays there when its first control gets the focus nothing asked for", async () => {
    expect(firstLine(await show(list(buttons, 2)))).toContain("button 3");
    expect(firstLine(await show(list(fields, 4)))).toContain("field 2");
  });

  it("stays there when a key press opens the page it is on", async () => {
    const shown = await show(<Pages />);
    await shown.user.keyboard("{Tab}{Enter}");
    expect(firstLine(shown)).toContain("button 5");
  });

  it("shows that control at the first Tab and at the first typed text", async () => {
    const shown = await show(list(buttons, 4));
    await shown.user.keyboard("{Tab}");
    expect(firstLine(shown)).toContain("button 1");

    const form = await show(list(fields, 6));
    expect(form.frame()).not.toContain("field 1");
    await form.user.keyboard("!");
    expect(form.frame()).toContain("field 1!");
  });

  it("scrolls to a control that asks for the focus", async () => {
    const asking = (
      <Button key="asking" size="small" autoFocus>
        asking
      </Button>
    );
    expect((await show(list([...lines, asking], 1))).frame()).toContain("asking");
    expect((await show(list([asking, ...lines], 3))).frame()).toContain("asking");
  });
});
