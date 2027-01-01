import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ErrorBoundary } from "../../src/index.ts";
import { closeConsoled, consoled } from "./overlay-app.tsx";

const PASSWORD = "swordfish77";

/** Fails while it draws, with what its own password field held until then. */
function Login({ refused }: { readonly refused: boolean }) {
  const [password] = useState(PASSWORD);
  if (refused) throw new Error(`refused ${password}`);
  return <input type="password" aria-label="Password" defaultValue={password} />;
}

function App() {
  const [refused, setRefused] = useState(false);
  return (
    <main onKeyDown={() => setRefused(true)}>
      <button autoFocus>Log in</button>
      <ErrorBoundary>
        <Login refused={refused} />
      </ErrorBoundary>
    </main>
  );
}

describe("an error that takes its password field away", () => {
  afterEach(closeConsoled);

  it("is told without the password", async () => {
    const app = await consoled(<App />);

    await app.type("x");

    const printed = JSON.stringify(await app.ask("console"));
    expect(printed).toContain("sytui.react.error-handled");
    expect(printed).toContain("sytui.boundary.caught");
    expect(printed).not.toContain("swordfish");
  });
});
