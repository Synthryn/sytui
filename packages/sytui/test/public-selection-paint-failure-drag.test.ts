import { nativeFacadeDisposalStatus } from "../src/native-facade-disposal.ts";

import { registerLoadedNativeSession } from "../src/host/native.ts";
import { TextSelectionController } from "../src/controllers/index.ts";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { type NativeTextSelection } from "../src/host/index.ts";

import { createNativeFacadeBridge } from "../src/native-facade.ts";

import { TestInput, TestOutput, appOptions } from "./public-facade-fixtures.ts";
import { directSource } from "./native-facade-fixtures.ts";
import { FramedFakeNativeSession } from "./native-facade-fake-session.ts";
import { createSourceApp } from "../src/host-app.ts";
import { createTestFrameSource } from "./support/host-source.ts";
import {
  applicationSelection,
  pointer,
  startupSelectionState,
  completeStartupAssertions,
  NO_DISPOSAL_OBSERVER,
  modelSelectionFrame,
  observeSettlement,
  includesFailure,
  fulfilledResult,
  paintDiagnosticStage,
  paintFailureModel,
  rejectionOf,
} from "./public-selection-paint-support.ts";

describe("paint failure JS lifecycle model", () => {
  it.each(["eager", "delayed"] as const)(
    "completes %s application when its frame subscriber leaves source custody unchanged",
    async (application) => {
      const model = await paintFailureModel("unchanged", { application });
      const beforeFrame = model.controller.frame;
      const host = model.start(false);
      try {
        fulfilledResult(await model.job);
        fulfilledResult(await host);
        expect(model.trace).toContain("frame-subscriber");
        expect(model.trace).not.toContain("native-dispose-entered");
        expect(model.runtime.lastNativeCommit?.nativeFrame?.frameHash).toBe("2");
        expect(model.controller.frame).not.toBe(beforeFrame);
        expect(model.controller.frame).toMatchObject({
          unicodeProfile: "sytui-unicode-17-narrow-v1",
          columns: 80,
          rows: 24,
          spans: [{ id: "1", row: 0, column: 0, width: 1, text: "a", selectable: true }],
        });
        expect(model.controller.frame?.cells?.[0]).toMatchObject({
          kind: "head",
          spanId: "1",
          selectable: true,
        });
        expect(model.session.lastAppliedCommit()?.transaction).toBe("2");
        expect(model.runtime.lastError).toBeNull();
        expect(model.host.writes).toEqual([]);
        expect(model.state()).toMatchObject({
          ackSettled: true,
          published: 1,
          outputCalls: 0,
          sourceVersion: 0,
        });
        await model.dispose();
        expect(nativeFacadeDisposalStatus(model.owner)).toBe("complete");
        expect(await model.close()).toMatchObject({
          status: "fulfilled",
          value: { outcome: "closed", issues: [] },
        });
        expect(model.runtime.lastError).toBeNull();
      } finally {
        await model.settle();
        await host;
      }
    },
  );

  it("observes real retirement before settling a producer failure that submitted no paint", async () => {
    const model = await paintFailureModel();
    const host = model.start(true);
    try {
      await model.retirementWaiting;
      expect(model.session.commits).toHaveLength(1);
      expect(model.disposalSnapshots).toEqual([
        { ackSettled: false, jobSettled: false, hostSettled: false },
      ]);
      const [job, rendered] = await Promise.all([model.job, host]);
      expect(() => model.active.bind("2")).toThrow(/cannot bind/);
      expect(model.active.transaction).toBeNull();
      expect(job.status).toBe("rejected");
      expect(rendered.status).toBe("rejected");
      expect(includesFailure(rejectionOf(rendered), model.primary)).toBe(true);
      expect(includesFailure(rejectionOf(job), model.cleanup)).toBe(true);
      expect(model.trace.indexOf("native-retired")).toBeLessThan(
        model.trace.indexOf("job-settled"),
      );
      expect(model.trace.indexOf("job-settled")).toBeLessThan(model.trace.indexOf("host-settled"));
      expect(model.runtime.lastError).not.toBeNull();
      expect(model.runtime.failure).toBe(model.primary);
      expect(model.session.isDisposed()).toBe(true);
      await expect(model.operations.whenIdle()).rejects.toBe(model.primary);
      const idle = await observeSettlement(model.app.whenIdle(), NO_DISPOSAL_OBSERVER);
      expect(idle.status).toBe("rejected");
      expect(includesFailure(rejectionOf(idle), model.primary)).toBe(true);
      expect(nativeFacadeDisposalStatus(model.owner)).toBe("failed");
      const closing = await model.close();
      expect(closing.status).toBe("rejected");
      expect(includesFailure(rejectionOf(closing), model.cleanup)).toBe(true);
      expect(model.host.writes).toEqual([]);
      expect(model.state()).toMatchObject({ published: 0, outputCalls: 0 });
    } finally {
      await model.settle();
      await host;
    }
  });

  it("cancels the owned barrier so the submitted ACK unwinds before disposal and job completion", async () => {
    const model = await paintFailureModel();
    const host = model.start(false);
    try {
      await paintDiagnosticStage(model.outputWaiting, model.job);
      expect(model.session.commits).toHaveLength(2);
      expect(model.state()).toMatchObject({
        ackSettled: false,
        jobSettled: false,
        hostSettled: false,
      });
      model.host.host.rejectNativeOutputAuthority(model.primary);
      await model.retirementWaiting;
      expect(model.disposalSnapshots).toEqual([
        { ackSettled: true, jobSettled: false, hostSettled: false },
      ]);
      expect(model.trace.indexOf("ack-unwound")).toBeLessThan(
        model.trace.indexOf("native-dispose-entered"),
      );
      const [job, rendered] = await Promise.all([model.job, host]);
      expect(job.status).toBe("rejected");
      expect(rendered.status).toBe("rejected");
      expect(includesFailure(rejectionOf(rendered), model.primary)).toBe(true);
      expect(includesFailure(rejectionOf(job), model.cleanup)).toBe(true);
      expect(model.trace.indexOf("native-retired")).toBeLessThan(
        model.trace.indexOf("job-settled"),
      );
      expect(model.trace.indexOf("job-settled")).toBeLessThan(model.trace.indexOf("host-settled"));
      expect(model.runtime.lastError).not.toBeNull();
      expect(model.runtime.failure).toBe(model.primary);
      expect(model.session.isDisposed()).toBe(true);
      await expect(model.operations.whenIdle()).rejects.toBe(model.primary);
      const idle = await observeSettlement(model.app.whenIdle(), NO_DISPOSAL_OBSERVER);
      expect(idle.status).toBe("rejected");
      expect(includesFailure(rejectionOf(idle), model.primary)).toBe(true);
      expect(nativeFacadeDisposalStatus(model.owner)).toBe("failed");
      const closing = await model.close();
      expect(closing.status).toBe("rejected");
      expect(includesFailure(rejectionOf(closing), model.cleanup)).toBe(true);
      expect(model.host.writes).toEqual([]);
      expect(model.state()).toMatchObject({ published: 0, outputCalls: 0 });
    } finally {
      await model.settle();
      await host;
    }
  });
});

describe("ordinary application selection presentation", () => {
  it("keeps native content selection across idle without a semantic source publication", async () => {
    let renders = 0;
    const source = createTestFrameSource({
      initialState: { text: "CopyProbe" },
      render: (state) => {
        renders += 1;
        return createElement("text", { selectable: true }, state.text);
      },
    });
    const app = createSourceApp({ ...appOptions(new TestInput(), new TestOutput()), source });
    try {
      await app.start();
      const selection = applicationSelection(app);
      const before = renders;
      const revision = app.interaction.artifacts?.sceneRevision;
      await pointer(app, "press", 0);
      expect(selection.snapshot.dragging).toBe(true);
      await pointer(app, "move", 8);
      expect(selection.copy()).toBe("CopyProbe");
      expect(selection.snapshot.dragging).toBe(true);
      await pointer(app, "release", 8);
      expect(selection.snapshot.dragging).toBe(false);
      expect(selection.copy()).toBe("CopyProbe");
      expect(renders).toBe(before);
      expect(app.interaction.artifacts?.sceneRevision).toBe(revision);
      expect(
        selection.frame?.spans
          .filter((span) => span.rendererSelected)
          .map((span) => span.text)
          .join(""),
      ).toBe("CopyProbe");
      expect(selection.frame?.cells?.filter((cell) => cell.rendererSelected)).toHaveLength(9);
      expect(app.lastError).toBeNull();
    } finally {
      await expect(app.close()).resolves.toMatchObject({ outcome: "closed", issues: [] });
      expect(app.lastError).toBeNull();
    }
  });

  it("does not preserve a drag across an actual same-looking source update", async () => {
    const source = createTestFrameSource({
      initialState: { text: "CopyProbe", version: 0 },
      render: (state) => createElement("text", { selectable: true }, state.text),
    });
    const app = createSourceApp({ ...appOptions(new TestInput(), new TestOutput()), source });
    try {
      await app.start();
      const selection = applicationSelection(app);
      await pointer(app, "press", 0);
      expect(selection.snapshot.dragging).toBe(true);
      const revision = app.interaction.artifacts?.sceneRevision;
      source.setState({ text: "CopyProbe", version: 1 });
      await app.whenIdle();
      expect(app.interaction.artifacts?.sceneRevision).not.toBe(revision);
      expect(selection.snapshot.dragging).toBe(false);
      expect(app.lastError).toBeNull();
    } finally {
      await expect(app.close()).resolves.toMatchObject({ outcome: "closed", issues: [] });
      expect(app.lastError).toBeNull();
    }
  });
});

describe("native-owned initial presentation availability", () => {
  it("does not turn normal startup frame installation into an unavailable paint request", async () => {
    const session = new FramedFakeNativeSession();
    session.nativeFrameFactory = modelSelectionFrame;
    registerLoadedNativeSession(session);
    const controller = new TextSelectionController();
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
      textSelection: controller,
    });
    let installations = 0;
    const unsubscribe = controller.subscribe(() => {
      installations += 1;
    });
    const asserted = await observeSettlement(
      (async () => {
        expect(app.textSelection).toBe(controller);
        const started = await app.start();
        const afterStart = startupSelectionState(app, session, controller, installations);
        const committed = session.commits.length;
        try {
          await app.whenIdle();
        } catch (cause: unknown) {
          throw new Error(
            `startup publication join failed: ${JSON.stringify({
              started,
              afterStart,
              afterIdle: startupSelectionState(app, session, controller, installations),
            })}`,
            { cause },
          );
        }
        const evidence = JSON.stringify({
          started,
          afterStart,
          afterIdle: startupSelectionState(app, session, controller, installations),
        });
        expect(committed, evidence).toBeGreaterThan(0);
        expect(installations, evidence).toBeGreaterThan(0);
        expect(session.lastAppliedCommit()?.nativeFrame, evidence).toMatchObject({
          columns: 20,
          rows: 4,
          spans: [{ text: "a", selectable: true }],
        });
        expect(controller.frame, evidence).toMatchObject({
          columns: 20,
          rows: 4,
          spans: [{ text: "a", selectable: true }],
        });
        expect(controller.frame?.cells, evidence).toHaveLength(80);
        expect(controller.frame?.cells?.[0], evidence).toMatchObject({
          kind: "head",
          spanId: "1",
          selectable: true,
        });

        expect(app.lastError, evidence).toBeNull();
        expect(session.commits, evidence).toHaveLength(committed);
        expect(controller.snapshot.selection, evidence).toBeNull();
        await app.whenIdle();
        const afterSecondIdle = JSON.stringify(
          startupSelectionState(app, session, controller, installations),
        );
        expect(app.lastError, afterSecondIdle).toBeNull();
        expect(session.commits, afterSecondIdle).toHaveLength(committed);
        expect(controller.snapshot.selection, afterSecondIdle).toBeNull();
      })(),
      NO_DISPOSAL_OBSERVER,
    );
    unsubscribe();
    const closed = await observeSettlement(
      (async () => {
        await expect(app.close()).resolves.toMatchObject({ outcome: "closed", issues: [] });
        expect(app.lastError).toBeNull();
        expect(session.disposeCalls()).toBe(0);
      })(),
      NO_DISPOSAL_OBSERVER,
    );
    const disposed = await Promise.allSettled([
      Promise.resolve().then(() => session.dispose()),
      Promise.resolve().then(() => controller.dispose()),
    ]);
    completeStartupAssertions([asserted, closed, ...disposed]);
  });

  it("keeps startup/no-op decisions and real range changes free of errors under native output", async () => {
    const session = new FramedFakeNativeSession();
    let factories = 0;
    let selection: NativeTextSelection | undefined;
    const bridge = createNativeFacadeBridge({
      ...directSource({ current: null }),
      viewport: { columns: 20, rows: 4 },
      nativeOutputOwnership: "native",
      sessionOwnership: "caller",
      sessionFactory: () => {
        factories += 1;
        return session;
      },
      selection: () => selection,
    });
    const event = { type: "key" as const, key: "ArrowRight", modifiers: [], routeGeneration: "1" };
    try {
      bridge.requestSelectionPaint({ event, handled: true, changed: false });
      expect(bridge.lastError).toBeNull();
      expect(factories).toBe(0);
      expect(session.commits).toEqual([]);
      // Native-owned output paints the selection in its next commit; a range
      // change before the session starts neither fails nor opens a session.
      selection = { anchor: { row: 0, column: 0 }, extent: { row: 0, column: 1 } };
      bridge.requestSelectionPaint({ event: { ...event }, handled: true, changed: true });
      expect(bridge.lastError).toBeNull();
      expect(factories).toBe(0);
      expect(session.commits).toEqual([]);
      await expect(bridge.whenIdle()).resolves.toBeUndefined();
    } finally {
      await bridge.dispose();
      session.dispose();
    }
  });
});
