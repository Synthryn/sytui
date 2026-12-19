import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { render } from "../src/testing.ts";

async function box(className: string): Promise<string[]> {
  const view = await render(
    h("view", { className: `w-10 h-4 border border-white ${className}` }, h("text", null, "ab")),
    { columns: 14, rows: 5 },
  );
  const rows = view.frame().split("\n");
  await view.unmount();
  return [rows[0] ?? "", rows[1] ?? ""];
}

describe("per-side radius on a bordered cell box", () => {
  it.each([
    ["rounded-t-lg", "╭───╮", "└ab─┘"],
    ["rounded-b-lg", "┌───┐", "╰ab─╯"],
    ["rounded-l-lg", "╭───┐", "╰ab─┘"],
    ["rounded-tr-lg", "┌───╮", "└ab─┘"],
    ["rounded-lg", "╭───╮", "╰ab─╯"],
  ])("%s", async (className, top, bottom) => {
    expect(await box(className)).toEqual([top, bottom]);
  });
});
