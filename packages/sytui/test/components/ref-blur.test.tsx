import { createElement as h, createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DirectHandle } from "../../src/react/direct/public-instance.ts";
import { mount, unmountAll } from "./support.ts";

describe("ref.blur() in a running app", () => {
  afterEach(unmountAll);

  it("leaves nothing focused, also after later frames, until focus is given again", async () => {
    const ref = createRef<DirectHandle>();
    const onBlur = vi.fn<() => void>();
    const onKeyDown = vi.fn<() => void>();
    const tree = (label: string) =>
      h("view", { ref, focusable: true, onBlur, onKeyDown }, h("text", null, label));
    const view = await mount(tree("one"));

    ref.current?.blur();
    await view.rerender(tree("two"));
    expect(onBlur).toHaveBeenCalledTimes(1);
    await view.user.keyboard("a");
    expect(onKeyDown).not.toHaveBeenCalled();

    await view.user.keyboard("{Tab}");
    await view.user.keyboard("a");
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });
});
