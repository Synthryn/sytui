import { StrictMode, useEffect, type ReactNode } from "react";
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

  it("leaves what is outside a deeper StrictMode mounting once, as it does on the web", async () => {
    let mounts = 0;
    const Outside = ({ children }: { readonly children: ReactNode }) => {
      useEffect(() => void (mounts += 1), []);
      return children;
    };
    const view = await render(
      <Outside>
        <StrictMode>
          <span>x</span>
        </StrictMode>
      </Outside>,
    );
    expect(mounts).toBe(1);
    await view.unmount();
  });
});
