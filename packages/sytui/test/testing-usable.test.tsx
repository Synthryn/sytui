import { afterEach, describe, expect, it } from "vitest";

import { Button } from "../src/components/button/index.ts";
import { Group } from "../src/components/group/index.ts";
import { NumberField } from "../src/components/number-field/index.ts";
import { Input } from "../src/components/text-field/input.ts";
import { ToggleButton } from "../src/components/toggle-button/index.ts";
import { expectUsable, render, type RenderResult } from "../src/testing.ts";

let view: RenderResult | undefined;

describe("testing: expectUsable", () => {
  afterEach(async () => {
    await view?.unmount();
    view = undefined;
  });

  it("passes a screen whose controls show focus, their whole label, and take the keyboard", async () => {
    view = await render(
      <div className="flex flex-col gap-1 p-1">
        <Input aria-label="Name" />
        <NumberField aria-label="Count" defaultValue={2}>
          <Group>
            <Button slot="decrement">-</Button>
            <Input />
            <Button slot="increment">+</Button>
          </Group>
        </NumberField>
        <Button>Send</Button>
      </div>,
    );
    await expect(expectUsable(view)).resolves.toBeUndefined();
  });

  it("names what a user could not see or reach", async () => {
    view = await render(
      <div className="flex flex-col gap-1 p-1">
        <Button className={() => ""}>Plain</Button>
        <Button className="w-4 overflow-hidden px-0">Save changes</Button>
        <div role="button">Dead</div>
      </div>,
    );
    const failure = await expectUsable(view).then(
      () => "",
      (error: unknown) => String(error),
    );
    expect(failure).toContain('button "Plain": looks the same with and without focus');
    expect(failure).toContain('button "Save changes": the label is cut off');
    expect(failure).toContain('button "Dead": cannot be reached with the keyboard');
    expect(failure.split("\n- ")).toHaveLength(4);
  });

  it("sees a focus ring between close neighbours, and that a control there has none", async () => {
    view = await render(
      <div className="flex flex-col">
        <Input aria-label="Above" size="small" />
        <div className="flex flex-row gap-[1ch]">
          <Button>One</Button>
          <ToggleButton>Ringed</ToggleButton>
          <Button className={() => "self-center"}>Plain</Button>
          <Button>Three</Button>
        </div>
        <Input aria-label="Below" size="small" />
      </div>,
    );
    await expect(expectUsable(view)).rejects.toThrow(
      /^expectUsable:\n- button "Plain": looks the same with and without focus$/u,
    );
  });

  it("reports a label cut inside the padding and focus that lands off screen", async () => {
    view = await render(
      <div className="flex flex-col gap-1 p-1">
        <Button className="w-[10ch]">Save all changes now</Button>
        <Button className="absolute left-[100ch]">Elsewhere</Button>
      </div>,
    );
    const failure = await expectUsable(view).then(
      () => "",
      (error: unknown) => String(error),
    );
    expect(failure).toContain('button "Save all changes now": the label is cut off');
    expect(failure).toContain('button "Elsewhere": takes the focus where it cannot be seen');
  });
});
