import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Button,
  DialogTrigger,
  ModalOverlay,
  OverlayArrow,
  Popover,
  Tooltip,
  TooltipTrigger,
} from "../../src/index.ts";
import { mount, unmountAll } from "./support.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { createRef } from "react";

describe("overlay exit and arrow", () => {
  afterEach(unmountAll);

  it("keeps a closing popover for its exit duration, without taking keys", async () => {
    const pressed = vi.fn<() => void>();
    const view = await mount(
      <DialogTrigger defaultOpen>
        <Button>Open</Button>
        <Popover exitDuration={60_000}>
          {({ isExiting }) => <Button onPress={pressed}>{`exiting ${String(isExiting)}`}</Button>}
        </Popover>
      </DialogTrigger>,
    );
    await view.user.keyboard("{Escape}");
    expect(view.queryByText("exiting true")).not.toBeNull();
    await view.user.keyboard("{Enter}");
    expect(pressed).not.toHaveBeenCalled();
  });

  it("renders a modal overlay entering once, then settled", async () => {
    const seen: boolean[] = [];
    await mount(
      <ModalOverlay defaultOpen>
        {({ isEntering }) => {
          seen.push(isEntering);
          return <Button>ok</Button>;
        }}
      </ModalOverlay>,
    );
    expect([seen[0], seen.at(-1)]).toEqual([true, false]);
  });

  it("puts a tooltip's arrow between the tooltip and its trigger", async () => {
    const arrow = createRef<DirectHandle>();
    const tip = createRef<DirectHandle>();
    await mount(
      <div className="flex flex-col pt-4">
        <TooltipTrigger defaultOpen>
          <Button>Save</Button>
          <Tooltip ref={tip} placement="bottom">
            <OverlayArrow ref={arrow} />
            <span>Writes the file</span>
          </Tooltip>
        </TooltipTrigger>
      </div>,
      { columns: 40, rows: 12 },
    );
    const box = tip.current?.getRect();
    expect(box).toBeDefined();
    expect(arrow.current?.getRect()?.row).toBe(Number(box?.row) - 1);
  });
});
