import { StrictMode, useEffect } from "react";
import { describe, expect, it } from "vitest";
import { render } from "../src/testing.ts";

describe("<StrictMode> around the app", () => {
  it("mounts effects twice on the first render, as it does on the web", async () => {
    let mounts = 0;
    const Probe = () => {
      useEffect(() => void (mounts += 1), []);
      return <span>x</span>;
    };
    const view = await render(
      <StrictMode>
        <Probe />
      </StrictMode>,
    );
    expect(mounts).toBe(2);
    await view.unmount();
  });
});
