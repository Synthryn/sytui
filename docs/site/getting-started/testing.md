# Test behavior before the terminal

```tsx
/** @jsxImportSource sytui */

import { renderComponent } from "@sytui/testing";
import { Button } from "sytui/ui";

export async function testRunAction(): Promise<void> {
  let runs = 0;
  const renderer = renderComponent(
    () => (
      <Button commandId="build.run" label="run build">
        run build
      </Button>
    ),
    {
      actions: {
        "build.run": (): void => {
          runs += 1;
        },
      },
      viewport: { columns: 20, rows: 8 },
    },
  );

  try {
    const button = renderer.screen.getByRole("button", { name: "run build" });
    const result = await renderer.user.clickTarget(button);
    if (!result.ok || runs !== 1) throw new Error("run action was not handled");
  } finally {
    renderer.dispose();
  }
}
```

`@sytui/testing` is a deterministic, headless test boundary. Query the
semantic role and name, drive the same user action a terminal user would, and
dispose the renderer after each test. This catches command wiring, focus, and
20-column layout without a real terminal or clock.

Run the app's normal build and test commands from the checkout. Add a real PTY
check when the risk is terminal lifecycle, physical output, split input, or
resize delivery:

```sh
npm --prefix examples/sytui-pty-smoke run test:node
```

Keep this headless check as the fast feedback loop. Use a PTY only when
terminal lifecycle, physical output, split input, or resize delivery is the
behavior under test.
