import { describe, expect, it } from "vitest";
import { Button } from "../src/components/button/button.ts";
import { mount, unmountAll } from "./components/support.ts";
import { createElement as h, useState } from "react";
import { afterEach } from "vitest";

function Status() {
  const [count, setCount] = useState(0);
  return (
    <div>
      <div role="status" aria-label="Notices">
        saved {count}
      </div>
      <Button onPress={() => setCount((value) => value + 1)}>again</Button>
    </div>
  );
}

describe("announcements", () => {
  afterEach(unmountAll);

  it("carry a live region's text once, not on later frames", async () => {
    const view = await mount(h(Status));
    const live = (): string[] => view.accessibility().liveUpdates.map((update) => update.text);
    await view.user.keyboard("{Tab}");
    await view.user.keyboard("{Tab}");
    expect(live()).toEqual([]);
    await view.user.keyboard("{Enter}");
    expect(live()).toEqual(["saved 1"]);
  });
});
