import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { registerLoadedNativeSession } from "../src/host/native.ts";
import { type SytuiApp } from "../src/index.ts";
import { withTimeout } from "./native-facade-fixtures.ts";
import { FramedFakeNativeSession } from "./native-facade-fake-session.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";
import { createSourceApp } from "../src/host-app.ts";
import { createHostedApp } from "../src/react-app.ts";
import { omitUndefined } from "../src/runtime/optional.ts";

function failCommit(session: FramedFakeNativeSession): void {
  session.throwOnCommit = true;
}

function failWitness(session: FramedFakeNativeSession): void {
  const initial = session.lastAppliedCommit();
  if (initial === null) throw new Error("initial native witness missing");
  session.appliedCommitFactory = (transaction, context) => ({
    ...initial,
    transaction,
    ...(context.frame === undefined ? {} : { frame: context.frame }),
    rootEpoch: context.rootEpoch,
    sceneRevision: "999",
  });
}

async function closeFromCallback(app: SytuiApp<null>, wait: boolean): Promise<unknown> {
  const closing = app.close();
  if (wait) {
    try {
      await closing;
    } catch (cause: unknown) {
      if (cause instanceof Error && "code" in cause) return cause.code;
      throw cause;
    }
  }
  return undefined;
}

describe("facade native publication failure", () => {
  it.each([
    { failure: "commit", fail: failCommit },
    { failure: "witness", fail: failWitness },
  ])(
    "settles invalidate and teardown after a native $failure failure without an active run",
    async ({ fail }) => {
      const session = new FramedFakeNativeSession();
      registerLoadedNativeSession(session);
      const input = new TestInput();
      const output = new TestOutput();
      const app = createSourceApp(appOptions(input, output, { nativeSession: () => session }));
      try {
        await app.start();
        fail(session);
        await expect(withTimeout(app.invalidate())).rejects.toMatchObject({
          code: "SYTUI_APP_FAILURE",
        });
        await withTimeout(app.close());
        expect(app.snapshot.state).toBe("closed");
        expect(session.disposeCalls()).toBe(1);
        expect(input.listenerCount("data")).toBe(0);
        expect(output.listenerCount("resize")).toBe(0);
      } finally {
        await app.close();
      }
    },
  );
});

describe("facade callback close ownership", () => {
  it.each([
    { wait: true, expected: "SYTUI_REENTRANT_QUEUE_WAIT" },
    { wait: false, expected: undefined },
  ])("supports callback close with self-await=$wait", async ({ wait, expected }) => {
    let app: SytuiApp<null>;
    let waitFailure: unknown;
    let called = false;
    const input = new TestInput();
    const output = new TestOutput();
    app = createHostedApp(
      omitUndefined({
        advanced: appOptions(input, output).advanced,
        actions: {
          close: async () => {
            called = true;
            waitFailure = await closeFromCallback(app, wait);
          },
        },
        keymap: [{ id: "close", title: "close", source: "application", keys: "F2" }],
        element: createElement("text", null, "ready"),
      }),
    );
    try {
      await app.start();
      // The callback starts the close, so the dispatch that ran it settles into a closed lifecycle.
      await expect(
        withTimeout(
          app.interaction.dispatchAsync({
            type: "key",
            key: "F2",
            modifiers: [],
            routeGeneration: "1",
          }),
        ),
      ).rejects.toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });
      expect(called).toBe(true);
      expect(waitFailure).toEqual(expected);
      await expect(withTimeout(app.close())).resolves.toMatchObject({ outcome: "closed" });
      expect(app.snapshot.state).toBe("closed");
      expect(input.listenerCount("data")).toBe(0);
    } finally {
      await app.close();
    }
  });
});
