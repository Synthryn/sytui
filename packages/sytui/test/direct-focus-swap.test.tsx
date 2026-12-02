import { createElement, useEffect, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useHandleRef } from "../src/components/shared/utils.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;

/** One key-receiving step; each step is a new element that takes focus when it mounts. */
function Step(props: { n: number; onKey: () => void }): ReactElement {
  const ref = useHandleRef();
  useEffect(() => ref.current?.focus(), [ref]);
  return createElement(
    "view",
    { key: props.n, id: `step${props.n}`, ref, focusable: true, onKeyDown: props.onKey },
    createElement("text", null, `step ${props.n}`),
  );
}

function Wizard(props: { seen: string[] }): ReactElement {
  const [n, setN] = useState(0);
  return createElement(Step, {
    key: n,
    n,
    onKey: () => {
      props.seen.push(`step${n}`);
      setN(n + 1);
    },
  });
}

describe("keys pressed while the focused element is swapped", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("delivers every rapid key press to the element that replaced the focused one", async () => {
    const seen: string[] = [];
    mounted = await render(createElement(Wizard, { seen }), { columns: 30, rows: 5 });
    await mounted.user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(seen).toEqual(["step0", "step1", "step2", "step3"]);
  });
});
