import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { describe, expect, it } from "vitest";
import { InputInteractionHost } from "../../src/host/interaction-host.ts";
import { isNativeOutputAbortCancellation } from "../../src/host/native-output.ts";
import {
  abortNativeRenderLayout,
  beginNativeRenderLayout,
  failNativeRenderLayout,
  registerNativeRootProjectionBridge,
} from "../../src/host/render-publication-private.ts";
import { artifacts as interactionArtifacts } from "./native-interaction-fixtures.ts";

describe("native render layout abort", () => {
  it("releases a pre-admission geometry wait without cancelling a replacement", async () => {
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    registerNativeRootProjectionBridge({ closed: false, routeGeneration: "1" }, host);
    const artifacts = interactionArtifacts();
    const attempt = {
      attempt: {},
      hostWriteTransactionId: "1",
      targetFrameId: "1",
      sessionGeneration: artifacts.sessionGeneration,
      sceneRevision: artifacts.sceneRevision,
      viewport: { columns: 80, rows: 24 },
      sourceArtifacts: artifacts,
    };
    const layout = beginNativeRenderLayout(host, attempt, artifacts);
    const failure = layout?.projected.catch((cause: unknown) => cause);
    abortNativeRenderLayout(artifacts, "1", 1n);
    expect(isNativeOutputAbortCancellation(await failure)).toBe(true);
    await layout?.finish(true);
    layout?.retire();

    const replacement = beginNativeRenderLayout(
      host,
      { ...attempt, targetFrameId: "2" },
      artifacts,
    );
    let settled = false;
    const replacementFailure = replacement?.projected.catch((cause: unknown) => {
      settled = true;
      return cause;
    });
    abortNativeRenderLayout(artifacts, "1", 1n);
    await Promise.resolve();
    expect(settled).toBe(false);
    abortNativeRenderLayout(artifacts, "2", 2n);
    expect(isNativeOutputAbortCancellation(await replacementFailure)).toBe(true);
    await replacement?.finish(true);
    replacement?.retire();
  });

  it("fails only the render of the frame whose commit was refused", async () => {
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    registerNativeRootProjectionBridge({ closed: false, routeGeneration: "1" }, host);
    const artifacts = interactionArtifacts();
    const layout = beginNativeRenderLayout(
      host,
      {
        attempt: {},
        hostWriteTransactionId: "2",
        targetFrameId: "2",
        sessionGeneration: artifacts.sessionGeneration,
        sceneRevision: artifacts.sceneRevision,
        viewport: { columns: 150, rows: 44 },
        sourceArtifacts: artifacts,
      },
      artifacts,
    );
    let settled = false;
    const failure = layout?.projected.catch((cause: unknown) => {
      settled = true;
      return cause;
    });
    // A refusal of an older frame's commit, arriving late after a resize.
    failNativeRenderLayout(host, new Error("stale commit refused"), "1");
    await Promise.resolve();
    expect(settled).toBe(false);
    failNativeRenderLayout(host, new Error("commit refused"), "2");
    expect(await failure).toMatchObject({ message: "commit refused" });
    expect(settled).toBe(true);
    await layout?.finish(true);
    layout?.retire();
  });
});
