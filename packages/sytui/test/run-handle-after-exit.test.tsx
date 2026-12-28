import { useEffect, type ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { run } from "../src/react-app.ts";
import { TestInput, TestOutput } from "./public-facade-fixtures.ts";

function Probe({ onMount }: { readonly onMount: () => void }): ReactElement {
  useEffect(onMount, [onMount]);
  return <span>ready</span>;
}

describe("run handle after the app has exited", () => {
  it("mounts nothing on rerender and resolves whenIdle", async () => {
    let mounts = 0;
    const onMount = (): void => {
      mounts += 1;
    };
    const handle = run(<span>first</span>, {
      advanced: { input: new TestInput(), output: new TestOutput() },
    });
    await handle.whenIdle();
    handle.exit();
    await handle.waitUntilExit();

    handle.rerender(<Probe onMount={onMount} />);
    await expect(handle.whenIdle()).resolves.toBeUndefined();
    expect(mounts).toBe(0);
  });
});
