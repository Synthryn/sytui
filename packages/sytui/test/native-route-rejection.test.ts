import { describe, expect, it } from "vitest";
import { ACTIVE_POINTER_ERROR } from "../src/host/interaction-pointer-state.ts";
import { MULTI_CONTACT_POINTER_ERROR } from "../src/host/interaction-pointer-contract.ts";
import { handlerError, interactionFailureOf } from "../src/host/interaction-handlers.ts";
import type { InteractionResult } from "../src/core/interaction-shared.ts";
import { hostFixture } from "./host/interaction-host-support.ts";
import { tolerateNativeRouteRejection } from "../src/native-facade-input-records.ts";

type App = ReturnType<typeof hostFixture>;

/** What an app does with a result it asked for itself. */
function demand(result: InteractionResult<unknown>): void {
  if (!result.ok) throw interactionFailureOf(result.error);
}

/** What the host does with the result of routing a key. */
function settle(result: InteractionResult<unknown>): void {
  if (!result.ok) tolerateNativeRouteRejection(result.error, "key");
}

describe("rejected terminal input", () => {
  it("drops a press that arrives while another contact is down", () => {
    expect(() => {
      tolerateNativeRouteRejection(ACTIVE_POINTER_ERROR, "mouse");
    }).not.toThrow();
  });

  it("drops a multi-contact sample", () => {
    expect(() => {
      tolerateNativeRouteRejection(MULTI_CONTACT_POINTER_ERROR, "mouse");
    }).not.toThrow();
  });

  it("drops a key and a position no route knows", () => {
    expect(() => {
      for (const code of ["interaction-command-invalid", "interaction-hit-test-invalid"] as const)
        tolerateNativeRouteRejection({ ...ACTIVE_POINTER_ERROR, code }, "key");
    }).not.toThrow();
  });

  it("still fails on a rejection that is not about the input itself", () => {
    expect(() => {
      tolerateNativeRouteRejection(
        { ...ACTIVE_POINTER_ERROR, code: "interaction-limit-exceeded" },
        "mouse",
      );
    }).toThrow(ACTIVE_POINTER_ERROR.remedy);
    const thrown = new Error("the handler's own");
    expect(() => {
      tolerateNativeRouteRejection(handlerError("key", thrown), "key");
    }).toThrow(thrown);
  });

  // The app asks for something that does not exist; its own mistake has the code of a bad event.
  it.each([
    ["interaction-focus-invalid", (app: App) => app.focus.focus(99n)],
    [
      "interaction-target-invalid",
      (app: App) => app.dispatcher.dispatch(99n, { kind: "keyboard", sequence: [] }),
    ],
    [
      "interaction-command-invalid",
      (app: App) => app.commands.register({ id: "", title: "No name", source: "application" }),
    ],
  ])("reaches the author as %s when a handler caused it", (code, mistake) => {
    const app = hostFixture({
      onKey: () => {
        demand(mistake(app));
      },
    });
    const outcome = app.host.dispatch({
      type: "key",
      key: "F5",
      modifiers: [],
      routeGeneration: "0",
    });
    expect(outcome.ok).toBe(false);
    expect(() => {
      settle(outcome);
    }).toThrow(expect.objectContaining({ code }));
  });

  it("still fails on a key bound to a command that needs arguments", () => {
    const { commands, focus, host } = hostFixture();
    expect(
      commands.register({
        id: "open",
        title: "Open",
        source: "focused-component",
        targetId: 2n,
        argumentSchema: { fields: [{ name: "path", kind: "string", required: true }] },
        keyboardRoutes: [{ keys: [{ key: "f5", modifiers: [] }] }],
      }),
    ).toMatchObject({ ok: true });
    expect(focus.focus(2n)).toMatchObject({ ok: true });
    const outcome = host.dispatch({ type: "key", key: "F5", modifiers: [], routeGeneration: "0" });
    expect(() => {
      settle(outcome);
    }).toThrow("provide every required command argument");
  });
});
