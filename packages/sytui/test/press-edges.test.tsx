import { describe, expect, it } from "vitest";
import { type ReactElement } from "react";
import { useHover } from "../src/components/shared/hover.ts";
import { usePress } from "../src/components/shared/press.ts";
import { toIntrinsicProps } from "../src/components/shared/props-render.ts";
import { render } from "../src/testing.ts";

function Target(props: {
  log: string[];
  labels: readonly [up: string, pressed: string];
  isDisabled?: boolean;
}): ReactElement {
  const { log } = props;
  const { pressProps, isPressed } = usePress({
    onPressStart: () => log.push("start"),
    onPressEnd: () => log.push("end"),
    onPress: () => log.push("press"),
  });
  const { hoverProps } = useHover({
    isDisabled: props.isDisabled ?? false,
    onHoverEnd: () => log.push("hover end"),
  });
  return (
    <div
      {...toIntrinsicProps({ ...pressProps, ...hoverProps })}
      className="flex w-[12ch] justify-center"
    >
      <span>{props.labels[Number(isPressed)]}</span>
    </div>
  );
}

const view = { columns: 30, rows: 4 };

describe("press and hover edges", () => {
  it("ends a press outside the element and restarts it on return", async () => {
    const log: string[] = [];
    const { user } = await render(<Target log={log} labels={["go", "go"]} />, view);
    await user.pointer({ column: 2, row: 0, action: "down" });
    await user.pointer({ column: 20, row: 2, action: "move" });
    await user.pointer({ column: 2, row: 0, action: "move" });
    await user.pointer({ column: 20, row: 2, action: "up" });
    expect(log.filter((entry) => !entry.startsWith("hover"))).toEqual([
      "start",
      "end",
      "start",
      "end",
    ]);
  });

  it("presses when the held cell changes from padding to text", async () => {
    const log: string[] = [];
    const { user } = await render(<Target log={log} labels={["up", "pressed!!!!"]} />, view);
    await user.pointer({ column: 1, row: 0, action: "down" });
    await user.pointer({ column: 1, row: 0, action: "up" });
    expect(log).toEqual(["start", "end", "press"]);
  });

  it("ends hover when disabled and press on unmount", async () => {
    const log: string[] = [];
    const host = (isDisabled: boolean): ReactElement => (
      <Target log={log} labels={["go", "go"]} isDisabled={isDisabled} />
    );
    const app = await render(host(false), view);
    const { user } = app;
    await user.pointer({ column: 2, row: 0, action: "down" });
    await app.rerender(host(true));
    expect(log).toEqual(["start", "hover end"]);
    await app.rerender(<div />);
    expect(log).toEqual(["start", "hover end", "end"]);
  });
});
