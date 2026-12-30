import { createElement as h } from "react";
import { describe, expect, it } from "vitest";

import { Button } from "../../src/components/button/button.ts";
import { Card } from "../../src/components/card/card.ts";
import { Dialog, DialogTrigger, Modal } from "../../src/components/index.ts";
import { Input } from "../../src/components/text-field/input.ts";
import { render } from "../../src/testing.ts";

const COLUMNS = 60;
const ROWS = 20;

async function painted(theme: string): Promise<string[]> {
  const view = await render(
    h(
      "div",
      { className: "flex h-full flex-col items-start bg-background" },
      h(Card, null, h(Button, null, "Save"), h(Input, { "aria-label": "Name" })),
      h(
        DialogTrigger,
        { defaultOpen: true },
        h(Button, null, "Open"),
        h(Modal, null, h(Dialog, { "aria-label": "Confirm" }, "Sure?")),
      ),
    ),
    {
      columns: COLUMNS,
      rows: ROWS,
      tailwind: { theme },
      styleEnvironment: { colorDepth: "truecolor" },
    },
  );
  const cells = Array.from({ length: ROWS * COLUMNS }, (_, at) => {
    const { text, foreground, background } = view.cellAt(at % COLUMNS, Math.floor(at / COLUMNS));
    return `${text}|${String(foreground)}|${String(background)}`;
  });
  await view.unmount();
  return cells;
}

describe("an app's theme reset", () => {
  it.each(["--*", "--container-*", "--spacing-*", "--radius-*"])(
    "leaves Button, Input, Card and Dialog as they look without it (%s)",
    async (namespace) => {
      const plain = await painted("");
      expect(await painted(`@theme { ${namespace}: initial; }`)).toEqual(plain);
    },
  );
});
