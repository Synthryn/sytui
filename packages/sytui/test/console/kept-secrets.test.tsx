import { useLayoutEffect, useState } from "react";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import type { AppConsole } from "../../src/console/port.ts";
import { openAppConsole } from "../../src/console/start.ts";
import { ErrorBoundary } from "../../src/index.ts";
import { closeConsoled, consoled } from "./overlay-app.tsx";
import { closeApps, open } from "./page-app.tsx";
import { fakeClock, testPlace } from "./start-support.ts";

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

/** Fails over the first value its field takes, which no frame has shown. */
function Refuses() {
  const [password, setPassword] = useState("");
  if (password !== "") throw new Error(`refused ${password}`);
  return <input type="password" aria-label="Password" value="" autoFocus onChange={setPassword} />;
}

/** Empties its field at the first key, while its button and its text still have the password. */
function Clears({ onCleared }: { readonly onCleared?: () => void }) {
  const [password, setPassword] = useState(PASSWORD);
  useLayoutEffect(() => {
    if (password === "") onCleared?.();
  }, [password, onCleared]);
  return (
    <main>
      <button autoFocus onKeyDown={() => setPassword("")}>{`Log in with ${PASSWORD}`}</button>
      <input type="password" aria-label="Password" value={password} />
    </main>
  );
}

const field = (value: string) => <input type="password" aria-label="Password" value={value} />;

/** A console that is told of an app, and of none of its frames. */
async function attachable(): Promise<AppConsole> {
  const clock = fakeClock();
  const place = testPlace(clock);
  const appConsole = await openAppConsole("demo", { place, clock });
  onTestFinished(() => {
    appConsole?.close();
    place.remove();
  });
  if (appConsole === null) throw new Error("the console did not open");
  return appConsole;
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

  it("is told without a password that was pasted just before", async () => {
    const app = await consoled(
      <ErrorBoundary>
        <Refuses />
      </ErrorBoundary>,
    );

    await app.type(`\u001b[200~${PASSWORD}\u001b[201~`);

    const printed = JSON.stringify(await app.ask("console"));
    expect(printed).toContain("sytui.boundary.caught");
    expect(printed).not.toContain("swordfish");
  });
});

describe("what a password field held at the last frame", () => {
  afterEach(async () => {
    await closeConsoled();
    await closeApps();
  });

  it("is replaced at the next one, and gone once it is dropped", async () => {
    const { page, rerender } = await open(field("swordfish"));
    const held: unknown[] = [];
    for (const next of [field("marlin"), field("sturgeon"), <p key="none">none</p>]) {
      page.keepMasked();
      await rerender(next);
      held.push(page.maskedValues());
    }
    expect(held).toEqual([["swordfish", "marlin"], ["marlin", "sturgeon"], ["sturgeon"]]);

    page.dropMasked();

    expect(page.maskedValues()).toEqual([]);
  });

  it("is not kept unless a console asks for it", async () => {
    const { page, rerender, type } = await open(
      <input type="password" aria-label="Password" autoFocus />,
    );
    await type(PASSWORD);
    expect(page.maskedValues()).toEqual([PASSWORD]);

    await rerender(<p>none</p>);

    expect(page.maskedValues()).toEqual([]);
  });

  it("is kept from before the first one", async () => {
    const appConsole = await attachable();
    const { page, rerender, type, view } = await open(
      <input type="password" aria-label="Password" autoFocus />,
    );
    appConsole.attach(view());

    await type(PASSWORD);
    await rerender(<p>none</p>);

    expect(page.maskedValues()).toContain(PASSWORD);
  });

  it("is not kept by a console that closed before it got the app", async () => {
    const appConsole = await attachable();
    const { page, rerender, view } = await open(field(PASSWORD));
    appConsole.close();
    appConsole.attach(view());

    await rerender(<p>none</p>);

    expect(page.maskedValues()).toEqual([]);
  });

  it("is in no element and not on the screen while the next one is drawn", async () => {
    const answers: unknown[] = [];
    const { page, list, type } = await open(
      <Clears onCleared={() => answers.push(list(), page.screen({ kind: "screen", svg: true }))} />,
    );
    page.keepMasked();

    await type("x");

    expect(answers).toHaveLength(2);
    expect(JSON.stringify(answers[0])).toContain("Log in with <redacted>");
    expect(JSON.stringify(answers[1])).toContain("Log in with •");
    expect(JSON.stringify(answers)).not.toContain("swordfish");
  });

  it("is not in the name of what the next one was drawn for", async () => {
    const app = await consoled(<Clears />);

    await app.type("x");

    const frames = JSON.stringify(await app.ask("frames"));
    expect(frames).toContain("Log in with <redacted>");
    expect(frames).not.toContain("swordfish");
  });
});
