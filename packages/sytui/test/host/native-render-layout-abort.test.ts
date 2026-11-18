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
});
